import { z } from "zod";

export const EventSourceSchema = z.enum(["discord", "slack", "webhook", "admin"]);
export type EventSource = z.infer<typeof EventSourceSchema>;

export const EventCategorySchema = z.enum([
  "cs_analysis",
  "feature_request",
  "incident",
  "security",
  "general",
]);
export type EventCategory = z.infer<typeof EventCategorySchema>;

export const RiskLevelSchema = z.enum(["low", "medium", "high"]);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

export const RunStatusSchema = z.enum([
  "triaged",
  "analyzed",
  "awaiting_approval",
  "approved",
  "held",
  "rejected",
  "published",
  "publish_uncertain",
  "failed",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const AnalysisSourceSchema = z.enum(["llm", "rule_demo", "fallback_on_error"]);
export type AnalysisSource = z.infer<typeof AnalysisSourceSchema>;

export const ThreadMessageInputSchema = z.object({
  author: z.string().min(1).max(80),
  content: z.string().min(1).max(8000),
  timestamp: z.string().optional(),
});
export type ThreadMessageInput = z.infer<typeof ThreadMessageInputSchema>;

export const IncomingThreadInputSchema = z.object({
  projectId: z.string().min(1).max(64).default("proj_default"),
  source: EventSourceSchema.default("admin"),
  channelId: z.string().min(1).max(80).default("demo-channel"),
  threadId: z.string().min(1).max(80).default("demo-thread"),
  author: z.string().min(1).max(80).default("operator"),
  title: z.string().min(1).max(200),
  messages: z.array(ThreadMessageInputSchema).min(1).max(100),
  idempotencyKey: z.string().max(120).optional(),
});
export type IncomingThreadInput = z.infer<typeof IncomingThreadInputSchema>;

export const TriageResultSchema = z.object({
  category: EventCategorySchema,
  riskLevel: RiskLevelSchema,
  requiresHumanApproval: z.boolean(),
  approvalReasons: z.array(z.string()),
  dedupeKey: z.string(),
  isDuplicate: z.boolean(),
  summaryLine: z.string(),
});
export type TriageResult = z.infer<typeof TriageResultSchema>;

export const CostEstimateSchema = z.object({
  feasible: z.enum(["yes", "conditional", "no"]),
  effortHoursMin: z.number().nonnegative(),
  effortHoursMax: z.number().nonnegative(),
  monthlyCostKrwMin: z.number().nonnegative(),
  monthlyCostKrwMax: z.number().nonnegative(),
  assumptions: z.array(z.string()),
  matchedRuleIds: z.array(z.string()),
});
export type CostEstimate = z.infer<typeof CostEstimateSchema>;

export const ActionItemSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
  priority: z.enum(["High", "Medium", "Low"]),
  ownerRole: z.string().min(1),
});
export type ActionItem = z.infer<typeof ActionItemSchema>;

export const VisualArtifactSchema = z.object({
  kind: z.enum(["mermaid", "chart", "none"]),
  title: z.string(),
  source: z.string().optional(),
  previewUrl: z.string().optional(),
  reason: z.string(),
});
export type VisualArtifact = z.infer<typeof VisualArtifactSchema>;

export const AnalysisReportSchema = z.object({
  background: z.string(),
  decisions: z.array(z.string()),
  risks: z.array(z.string()),
  actionItems: z.array(ActionItemSchema),
  estimate: CostEstimateSchema,
  relatedHistoryIds: z.array(z.string()),
  visual: VisualArtifactSchema,
  maskedInputPreview: z.string(),
  analysisSource: AnalysisSourceSchema.optional(),
  llmProvider: z.string().optional(),
  llmFailureReason: z.string().optional(),
});
export type AnalysisReport = z.infer<typeof AnalysisReportSchema>;

export const PublishTargetsSchema = z.object({
  notionDatabaseId: z.string().nullable(),
  jiraProjectKey: z.string().nullable(),
});
export type PublishTargets = z.infer<typeof PublishTargetsSchema>;

export const PublishInFlightStepSchema = z.object({
  target: z.enum(["notion", "jira"]),
  itemIndex: z.number().int().nonnegative().optional(),
  startedAt: z.string(),
});
export type PublishInFlightStep = z.infer<typeof PublishInFlightStepSchema>;

export const ManualPublishCheckpointSchema = z.object({
  target: z.enum(["notion", "jira"]),
  value: z.string(),
  actor: z.string(),
  recordedAt: z.string(),
});
export type ManualPublishCheckpoint = z.infer<typeof ManualPublishCheckpointSchema>;

export const PublishedLinksSchema = z.object({
  notionUrl: z.string().optional(),
  jiraKeys: z.array(z.string()).default([]),
  jiraUrls: z.array(z.string()).default([]),
  messengerMessageId: z.string().optional(),
  inFlightStep: PublishInFlightStepSchema.optional(),
  manualCheckpoints: z.array(ManualPublishCheckpointSchema).optional(),
});
export type PublishedLinks = z.infer<typeof PublishedLinksSchema>;

export const ApprovalDecisionSchema = z.enum(["approved", "held", "rejected"]);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const ApprovalDecisionInputSchema = z.object({
  decision: ApprovalDecisionSchema,
  reason: z.string().max(500).optional(),
  expectedHash: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{16}$/, "expectedHash는 16자리 hex 해시여야 합니다"),
});
export type ApprovalDecisionInput = z.infer<typeof ApprovalDecisionInputSchema>;

export const RecordPublishCheckpointInputSchema = z
  .object({
    notionUrl: z.string().trim().url("올바른 Notion URL을 입력해 주세요").max(500).optional(),
    jiraKey: z
      .string()
      .trim()
      .regex(/^[A-Z][A-Z0-9_]{1,19}-\d+$/, "Jira 티켓 키 형식이 올바르지 않습니다 (예: OPS-101)")
      .optional(),
    jiraUrl: z.string().trim().url("올바른 Jira URL을 입력해 주세요").max(500).optional(),
    resumePublish: z.boolean().default(true),
  })
  .refine((value) => Boolean(value.notionUrl || value.jiraKey), {
    message: "이미 생성된 Notion URL 또는 Jira 티켓 키 중 하나 이상을 입력해 주세요",
  });
export type RecordPublishCheckpointInput = z.infer<typeof RecordPublishCheckpointInputSchema>;

export type ApprovalStatus = "pending" | "approved" | "held" | "rejected" | "invalidated";

export interface ApprovalRecord {
  id: string;
  runId: string;
  payloadHash: string;
  status: ApprovalStatus;
  actor: string | null;
  actorId: string | null;
  selfApproved: boolean | null;
  reason: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface RunRecord {
  id: string;
  projectId: string;
  source: EventSource;
  channelId: string;
  threadId: string;
  title: string;
  status: RunStatus;
  payloadHash: string;
  requestedBy: string | null;
  publishTargets: PublishTargets | null;
  appliedGuardrailIds: string[];
  triage: TriageResult | null;
  analysis: AnalysisReport | null;
  published: PublishedLinks | null;
  approval: ApprovalRecord | null;
  createdAt: string;
  updatedAt: string;
}

export interface PricingRule {
  id: string;
  category: EventCategory;
  label: string;
  effortHoursMin: number;
  effortHoursMax: number;
  monthlyCostKrwMin: number;
  monthlyCostKrwMax: number;
  note: string;
}
