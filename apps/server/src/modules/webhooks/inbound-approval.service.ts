import { Inject, Injectable, Optional, type BeforeApplicationShutdown } from "@nestjs/common";
import { AppError } from "../../common/errors/app.error.js";
import { ErrorLogsRepository } from "../../database/repositories/error-logs.repository.js";
import { OutboxRepository } from "../../database/repositories/outbox.repository.js";
import { UsersRepository } from "../../database/repositories/users.repository.js";
import { OpsGateOrchestrator } from "../agents/orchestrator.service.js";
import { isDeferredShutdownError } from "../agents/publisher.service.js";
import type { InboundApprovalAction, InboundApprovalDispatchResult } from "./inbound-approval.types.js";

const WEBHOOK_SHUTDOWN_DRAIN_MS = 25_000;

@Injectable()
export class InboundApprovalService implements BeforeApplicationShutdown {
  private draining = false;
  private readonly pendingPublishTasks = new Set<Promise<void>>();

  constructor(
    @Inject(ErrorLogsRepository) private readonly errorLogs: ErrorLogsRepository,
    @Inject(UsersRepository) private readonly users: UsersRepository,
    @Inject(OpsGateOrchestrator) private readonly orchestrator: OpsGateOrchestrator,
    @Optional() @Inject(OutboxRepository) private readonly outbox?: OutboxRepository,
  ) {}

  async beforeApplicationShutdown(): Promise<void> {
    this.draining = true;
    this.orchestrator.beginShutdownDrain();

    if (this.pendingPublishTasks.size === 0) {
      return;
    }

    const pending = Promise.allSettled([...this.pendingPublishTasks]);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        pending,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, WEBHOOK_SHUTDOWN_DRAIN_MS);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  dispatch(action: InboundApprovalAction): InboundApprovalDispatchResult {
    // Fail-Closed: never allow unconfigured approver allowlists to grant approval power to everyone in a channel.
    if (action.allowedApproverIds.length === 0) {
      return {
        accepted: false,
        message:
          `승인자 목록(DISCORD_APPROVER_IDS)이 설정되지 않아 버튼 승인이 차단되었습니다. ` +
          `.env에 DISCORD_APPROVER_IDS=${action.actorId ?? "<your-discord-user-id>"} 를 등록해 주세요.`,
      };
    }

    const authorized = Boolean(action.actorId && action.allowedApproverIds.includes(action.actorId));
    if (!authorized) {
      return {
        accepted: false,
        message: "승인 권한이 없는 계정입니다. 허용된 승인자에게 요청해 주세요.",
      };
    }

    const linkedUser =
      action.provider === "discord" && action.actorId
        ? this.users.findByDiscordUserId(action.actorId)
        : null;

    if (linkedUser && linkedUser.role !== "owner" && linkedUser.role !== "approver") {
      return {
        accepted: false,
        message: `연결된 OpsGate 계정(${linkedUser.email})의 현재 권한(${linkedUser.role})으로는 승인할 수 없습니다.`,
      };
    }

    const actorLabel = action.actorId
      ? `${action.provider}:${action.actorName}(${action.actorId})`
      : `${action.provider}:${action.actorName}`;

    try {
      // Commit approval ledger + outbox synchronously inside SQLite (~1ms) so policy/hash/self-approval rejections
      // reply immediately to the clicker instead of silently failing after ACK.
      const committed = this.orchestrator.commitApprovalDecision(
        action.runId,
        {
          label: actorLabel,
          userId: linkedUser?.id ?? null,
        },
        {
          decision: action.decision,
          expectedHash: action.expectedHash,
          reason: action.decision === "rejected" ? `${action.provider} 버튼으로 거부됨` : undefined,
        },
      );

      if (committed.publishJobId && committed.run.analysis) {
        const { run, publishJobId } = committed;
        const analysis = run.analysis!;

        // Register the async publish task synchronously so graceful shutdown awaits it before SQLite closes.
        const task = new Promise<void>((resolve) => {
          queueMicrotask(() => {
            if (this.draining) {
              try {
                this.outbox?.releaseForImmediateRetry(publishJobId);
              } catch {
                // ignore if DB already closed
              }
              resolve();
              return;
            }

            void this.orchestrator
              .executeQueuedPublish(run, analysis, publishJobId)
              .catch((err: unknown) => {
                if (isDeferredShutdownError(err)) {
                  return;
                }
                this.errorLogs.record({
                  projectId: run.projectId,
                  runId: run.id,
                  errorCode: `${action.provider.toUpperCase()}_PUBLISH_FAILED`,
                  httpStatus: 500,
                  layer: `webhook:${action.provider}`,
                  exceptionName: err instanceof Error ? err.name : "Error",
                  internalMessage: err instanceof Error ? err.message : String(err),
                  stackTrace: err instanceof Error ? err.stack ?? null : null,
                });
              })
              .finally(() => resolve());
          });
        });

        this.pendingPublishTasks.add(task);
        void task.finally(() => {
          this.pendingPublishTasks.delete(task);
        });
      }

      return {
        accepted: true,
        message: `OpsGate: \`${action.runId}\` 건의 **${action.decision}** 처리가 확정되었습니다. 완료 시 스레드로 회신합니다.`,
      };
    } catch (err: unknown) {
      const publicMessage =
        err instanceof AppError
          ? err.publicMessage
          : "승인 처리 중 오류가 발생했습니다. 어드민 에러 진단 탭을 확인해 주세요.";

      this.errorLogs.record({
        runId: action.runId,
        errorCode: err instanceof AppError ? err.code : `${action.provider.toUpperCase()}_APPROVAL_FAILED`,
        httpStatus: err instanceof AppError ? err.httpStatus : 500,
        layer: `webhook:${action.provider}`,
        exceptionName: err instanceof Error ? err.name : "Error",
        internalMessage: err instanceof Error ? err.message : String(err),
        stackTrace: err instanceof Error ? err.stack ?? null : null,
      });

      return {
        accepted: false,
        message: `승인이 거부되었습니다: ${publicMessage}`,
      };
    }
  }
}
