export type OutboxTarget = "messenger" | "publish" | "notion" | "jira";
export type OutboxStatus = "pending" | "sent" | "failed" | "dlq";

export interface OutboxJob {
  id: string;
  projectId: string;
  idempotencyKey: string;
  target: OutboxTarget;
  payloadJson: string;
  status: OutboxStatus;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  nextAttemptAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface OutboxBatchSummary {
  processed: number;
  sent: number;
  failed: number;
}
