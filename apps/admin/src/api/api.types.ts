import type {
  ConnectorCheckResult,
  ConnectorStatus,
  ErrorLogRecord,
  GuardrailExportResult,
  GuardrailRecord,
  OutboxBatchSummary,
  OutboxJob,
  ProjectRecord,
  RunRecord,
  RunResolutionRecord,
  UserPublic,
} from "@opsgate/shared";

export interface AuthUserResponse {
  user: UserPublic;
}

export interface SetupStatusResponse {
  needsSetup: boolean;
  requiresSetupCode: boolean;
}

export interface LogoutResponse {
  ok: boolean;
}

export interface UsersListResponse {
  users: UserPublic[];
}

export interface ProjectsListResponse {
  projects: ProjectRecord[];
}

export interface ProjectResponse {
  project: ProjectRecord;
}

export interface ConnectorsResponse {
  connectors: ConnectorStatus[];
}

export interface ConnectorCheckResponse {
  ok: boolean;
  connectors: ConnectorStatus[];
  results: ConnectorCheckResult[];
}

export interface RunsListResponse {
  runs: RunRecord[];
}

export interface RunResponse {
  run: RunRecord;
}

export interface OutboxListResponse {
  jobs: OutboxJob[];
}

export interface OutboxRetryResponse {
  job: OutboxJob;
  summary: OutboxBatchSummary;
}

export interface ErrorLogsListResponse {
  errors: ErrorLogRecord[];
}

export interface ErrorLogResponse {
  errorLog: ErrorLogRecord;
}

export interface GuardrailsListResponse {
  guardrails: GuardrailRecord[];
}

export interface GuardrailResponse {
  guardrail: GuardrailRecord;
}

export interface RecordResolutionResponse {
  resolution: RunResolutionRecord;
  draft: GuardrailRecord | null;
}

export type GuardrailExportResponse = GuardrailExportResult;

export type AdminTabKey = "runs" | "guardrails" | "errors" | "users" | "outbox";
