import type { ApprovalDecision } from "@opsgate/shared";

export type InboundApprovalProvider = "discord" | "telegram" | "slack";

export interface InboundApprovalAction {
  provider: InboundApprovalProvider;
  actorId?: string;
  actorName: string;
  runId: string;
  decision: ApprovalDecision;
  expectedHash: string;
  allowedApproverIds: string[];
}

export interface InboundApprovalDispatchResult {
  accepted: boolean;
  message: string;
}
