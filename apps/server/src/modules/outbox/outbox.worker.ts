import {
  Inject,
  Injectable,
  Optional,
  type BeforeApplicationShutdown,
  type OnModuleDestroy,
} from "@nestjs/common";
import type { OutboxBatchSummary } from "@opsgate/shared";
import { MESSENGER_ADAPTER_TOKEN, OUTBOX_BACKOFF_TOKEN } from "../../common/constants/di-tokens.js";
import { isUncertainPublishError } from "../../common/utils/publish-error.util.js";
import { ErrorLogsRepository } from "../../database/repositories/error-logs.repository.js";
import { OutboxRepository } from "../../database/repositories/outbox.repository.js";
import { RunsRepository } from "../../database/repositories/runs.repository.js";
import type { MessengerAdapter, MessengerMessage } from "../../integrations/integrations.types.js";
import { isDeferredShutdownError, PublisherService } from "../agents/publisher.service.js";

interface PublishOutboxPayload {
  runId: string;
  payloadHash?: string;
}

@Injectable()
export class OutboxWorker implements OnModuleDestroy, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private draining = false;
  private activeTick: Promise<OutboxBatchSummary> | null = null;

  constructor(
    @Inject(OutboxRepository) private readonly outbox: OutboxRepository,
    @Inject(ErrorLogsRepository) private readonly errorLogs: ErrorLogsRepository,
    @Inject(MESSENGER_ADAPTER_TOKEN) private readonly messenger: MessengerAdapter,
    @Optional() @Inject(OUTBOX_BACKOFF_TOKEN) private readonly backoffOverrideMs?: number,
    @Optional() @Inject(RunsRepository) private readonly runs?: RunsRepository,
    @Optional() @Inject(PublisherService) private readonly publisher?: PublisherService,
  ) {}

  onModuleDestroy(): void {
    this.draining = true;
    this.stop();
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.draining = true;
    this.stop();
    this.publisher?.beginShutdownDrain();
    if (this.activeTick) {
      await Promise.allSettled([this.activeTick]);
    }
  }

  start(intervalMs = 2500): void {
    if (this.timer || this.draining) {
      return;
    }

    this.timer = setInterval(() => {
      void this.processDueJobs();
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async processDueJobs(nowIso?: string): Promise<OutboxBatchSummary> {
    if (this.running || this.draining) {
      return { processed: 0, sent: 0, failed: 0 };
    }

    const tick = this.runBatch(nowIso);
    this.activeTick = tick;
    try {
      return await tick;
    } finally {
      if (this.activeTick === tick) {
        this.activeTick = null;
      }
    }
  }

  private async runBatch(nowIso?: string): Promise<OutboxBatchSummary> {
    this.running = true;
    let sent = 0;
    let failed = 0;

    try {
      const dueJobs = this.outbox.listDue(nowIso);

      for (const job of dueJobs) {
        if (this.draining) {
          break;
        }

        if (job.target === "publish") {
          const previewPayload = JSON.parse(job.payloadJson) as PublishOutboxPayload;
          if (this.publisher?.isPublishing(previewPayload.runId)) {
            continue;
          }
        }

        if (!this.outbox.claimLease(job.id, 60_000)) {
          continue;
        }

        try {
          if (job.target === "messenger") {
            const payload = JSON.parse(job.payloadJson) as MessengerMessage;
            await this.messenger.sendMessage(payload);
          } else if (job.target === "publish") {
            const payload = JSON.parse(job.payloadJson) as PublishOutboxPayload;

            if (!this.runs || !this.publisher) {
              throw new Error("PublisherService is not wired into OutboxWorker");
            }

            const run = this.runs.findById(payload.runId);
            if (!run || !run.analysis) {
              throw new Error(`Publish target run not ready: ${payload.runId}`);
            }

            if (!payload.payloadHash) {
              throw new Error(`Publish job ${job.id} missing payloadHash for run ${payload.runId}`);
            }

            await this.publisher.publish(run, run.analysis, job.id, payload.payloadHash);
          }

          this.outbox.markSent(job.id);
          sent += 1;
        } catch (err) {
          if (job.target === "publish" && isDeferredShutdownError(err)) {
            // Graceful shutdown paused cleanly after saving current progress; release lease for immediate resume on restart.
            this.outbox.releaseForImmediateRetry(job.id);
            break;
          }

          const message = err instanceof Error ? err.message : String(err);
          const uncertain = job.target === "publish" && isUncertainPublishError(err);

          let publishRunId: string | null = null;
          if (job.target === "publish") {
            try {
              publishRunId = (JSON.parse(job.payloadJson) as PublishOutboxPayload).runId ?? null;
            } catch {
              publishRunId = null;
            }
          }

          if (uncertain && publishRunId) {
            this.runs?.update(publishRunId, { status: "publish_uncertain" });
          }

          const updated = uncertain
            ? this.outbox.markDeadLetter(job.id, message)
            : this.outbox.markFailure(job.id, message, this.backoffOverrideMs);

          this.errorLogs.record({
            projectId: job.projectId,
            runId: publishRunId,
            errorCode: uncertain
              ? "PUBLISH_OUTCOME_UNCERTAIN"
              : updated.status === "dlq"
                ? "OUTBOX_MOVED_TO_DLQ"
                : "OUTBOX_DELIVERY_FAILED",
            httpStatus: uncertain ? 504 : 502,
            layer: "worker:outbox",
            exceptionName: err instanceof Error ? err.name : "OutboxError",
            internalMessage: `Outbox ${job.id} (key=${job.idempotencyKey}, attempt=${updated.attempts}/${updated.maxAttempts}): ${message}`,
            stackTrace: err instanceof Error ? err.stack ?? null : null,
          });

          failed += 1;
        }
      }

      return { processed: dueJobs.length, sent, failed };
    } finally {
      this.running = false;
    }
  }
}
