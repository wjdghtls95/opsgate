import { Inject, Injectable } from "@nestjs/common";
import { ErrorLogsRepository } from "../../database/repositories/error-logs.repository.js";
import { OpsGateOrchestrator } from "../agents/orchestrator.service.js";
import type { InboundApprovalAction, InboundApprovalDispatchResult } from "./inbound-approval.types.js";

@Injectable()
export class InboundApprovalService {
  constructor(
    @Inject(ErrorLogsRepository) private readonly errorLogs: ErrorLogsRepository,
    @Inject(OpsGateOrchestrator) private readonly orchestrator: OpsGateOrchestrator,
  ) {}

  dispatch(action: InboundApprovalAction): InboundApprovalDispatchResult {
    if (action.allowedApproverIds.length > 0) {
      const authorized = Boolean(action.actorId && action.allowedApproverIds.includes(action.actorId));

      if (!authorized) {
        return {
          accepted: false,
          message: "승인 권한이 없는 계정입니다. 허용된 승인자에게 요청해 주세요.",
        };
      }
    }

    const actorLabel = `${action.provider}:${action.actorName}`;

    // Trigger asynchronously so messaging webhooks receive ACK well under platform deadlines (e.g. Discord 3s)
    queueMicrotask(() => {
      void this.orchestrator
        .decideApproval(action.runId, actorLabel, {
          decision: action.decision,
          expectedHash: action.expectedHash,
          reason: action.decision === "rejected" ? `${action.provider} 버튼으로 거부됨` : undefined,
        })
        .catch((err: unknown) => {
          this.errorLogs.record({
            runId: action.runId,
            errorCode: `${action.provider.toUpperCase()}_APPROVAL_FAILED`,
            httpStatus: 500,
            layer: `webhook:${action.provider}`,
            exceptionName: err instanceof Error ? err.name : "Error",
            internalMessage: err instanceof Error ? err.message : String(err),
            stackTrace: err instanceof Error ? err.stack ?? null : null,
          });
        });
    });

    return {
      accepted: true,
      message: `OpsGate: \`${action.runId}\` 건의 **${action.decision}** 요청을 접수했습니다. 처리 완료 시 스레드로 회신합니다.`,
    };
  }
}
