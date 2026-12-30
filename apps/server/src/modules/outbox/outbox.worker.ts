import { Inject, Injectable, Optional, type OnModuleDestroy } from "@nestjs/common";
import type { OutboxBatchSummary } from "@opsgate/shared";
import { MESSENGER_ADAPTER_TOKEN, OUTBOX_BACKOFF_TOKEN } from "../../common/constants/di-tokens.js";
import { ErrorLogsRepository } from "../../database/repositories/error-logs.repository.js";
import { OutboxRepository } from "../../database/repositories/outbox.repository.js";
import type { MessengerAdapter, MessengerMessage } from "../../integrations/integrations.types.js";

@Injectable()
export class OutboxWorker implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(OutboxRepository) private readonly outbox: OutboxRepository,
    @Inject(ErrorLogsRepository) private readonly errorLogs: ErrorLogsRepository,
    @Inject(MESSENGER_ADAPTER_TOKEN) private readonly messenger: MessengerAdapter,
    @Optional() @Inject(OUTBOX_BACKOFF_TOKEN) private readonly backoffOverrideMs?: number,
  ) {}

  onModuleDestroy(): void {
    this.stop();
  }

  start(intervalMs = 2500): void {
    if (this.timer) {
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
    if (this.running) {
      return { processed: 0, sent: 0, failed: 0 };
    }

    this.running = true;
    let sent = 0;
    let failed = 0;

    try {
      const dueJobs = this.outbox.listDue(nowIso);

      for (const job of dueJobs) {
        try {
          if (job.target === "messenger") {
            const payload = JSON.parse(job.payloadJson) as MessengerMessage;
            await this.messenger.sendMessage(payload);
          }

          this.outbox.markSent(job.id);
          sent += 1;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const updated = this.outbox.markFailure(job.id, message, this.backoffOverrideMs);

          this.errorLogs.record({
            projectId: job.projectId,
            errorCode: updated.status === "dlq" ? "OUTBOX_MOVED_TO_DLQ" : "OUTBOX_DELIVERY_FAILED",
            httpStatus: 502,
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
