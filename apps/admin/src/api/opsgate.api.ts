import type {
  ApprovalDecision,
  ConnectorCheckTarget,
  CreateGuardrailInput,
  CreateProjectInput,
  CreateResolutionInput,
  CreateUserInput,
  InitialSetupInput,
  RecordPublishCheckpointInput,
  SupersedeGuardrailInput,
  ThreadMessageInput,
  UpdateProjectOpsLinksInput,
  UserRole,
} from "@opsgate/shared";
import { apiJson } from "./api-client";
import type {
  AuthUserResponse,
  ConnectorCheckResponse,
  ConnectorsResponse,
  ErrorLogResponse,
  ErrorLogsListResponse,
  GuardrailExportResponse,
  GuardrailResponse,
  GuardrailsListResponse,
  LogoutResponse,
  OutboxListResponse,
  OutboxRetryResponse,
  ProjectResponse,
  ProjectsListResponse,
  RecordResolutionResponse,
  RunResponse,
  RunsListResponse,
  SetupStatusResponse,
  UsersListResponse,
} from "./api.types";

export interface IngestAdminThreadPayload {
  projectId: string;
  author: string;
  title: string;
  messages: ThreadMessageInput[];
}

export const opsgateApi = {
  getSetupStatus: () => apiJson<SetupStatusResponse>("/api/auth/setup-status"),

  completeInitialSetup: (input: InitialSetupInput) =>
    apiJson<AuthUserResponse>("/api/auth/setup", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  getMe: () => apiJson<AuthUserResponse>("/api/auth/me"),

  login: (email: string, password: string) =>
    apiJson<AuthUserResponse>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),

  logout: () => apiJson<LogoutResponse>("/api/auth/logout", { method: "POST" }),

  listProjects: () => apiJson<ProjectsListResponse>("/api/projects"),

  createProject: (input: CreateProjectInput) =>
    apiJson<ProjectResponse>("/api/projects", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateProjectOpsLinks: (projectId: string, input: UpdateProjectOpsLinksInput) =>
    apiJson<ProjectResponse>(`/api/projects/${encodeURIComponent(projectId)}/ops-links`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),

  listConnectors: () => apiJson<ConnectorsResponse>("/api/connectors"),

  checkConnector: (target: ConnectorCheckTarget) =>
    apiJson<ConnectorCheckResponse>(`/api/connectors?target=${encodeURIComponent(target)}`),

  listRuns: (projectId: string) => {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    return apiJson<RunsListResponse>(`/api/runs${query}`);
  },

  ingestThread: (payload: IngestAdminThreadPayload) =>
    apiJson<RunResponse>("/api/runs/ingest", {
      method: "POST",
      body: JSON.stringify({
        ...payload,
        source: "admin",
        channelId: "admin-console",
        threadId: `thread-${Date.now()}`,
      }),
    }),

  decideApproval: (runId: string, decision: ApprovalDecision, expectedHash: string, reason?: string) =>
    apiJson<RunResponse>(`/api/runs/${runId}/approve`, {
      method: "POST",
      body: JSON.stringify({ decision, reason, expectedHash }),
    }),

  recordPublishCheckpoint: (runId: string, input: RecordPublishCheckpointInput) =>
    apiJson<RunResponse>(`/api/runs/${runId}/publish-checkpoint`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listOutbox: (projectId: string) => {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    return apiJson<OutboxListResponse>(`/api/outbox${query}`);
  },

  retryOutbox: (jobId: string) =>
    apiJson<OutboxRetryResponse>(`/api/outbox/${jobId}/retry`, { method: "POST" }),

  listErrorLogs: () => apiJson<ErrorLogsListResponse>("/api/errors"),

  resolveErrorLog: (errorLogId: string) =>
    apiJson<ErrorLogResponse>(`/api/errors/${errorLogId}/resolve`, { method: "POST" }),

  listUsers: () => apiJson<UsersListResponse>("/api/users"),

  createUser: (input: CreateUserInput) =>
    apiJson<AuthUserResponse>("/api/users", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateUserRole: (userId: string, role: UserRole) =>
    apiJson<AuthUserResponse>(`/api/users/${userId}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role }),
    }),

  updateUserDiscordId: (userId: string, discordUserId: string | null) =>
    apiJson<AuthUserResponse>(`/api/users/${userId}/discord`, {
      method: "PATCH",
      body: JSON.stringify({ discordUserId }),
    }),

  deleteUser: (userId: string) =>
    apiJson<AuthUserResponse>(`/api/users/${userId}`, {
      method: "DELETE",
    }),

  changeOwnPassword: (currentPassword: string, newPassword: string) =>
    apiJson<LogoutResponse>("/api/auth/password", {
      method: "PATCH",
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  listGuardrails: (projectId: string) =>
    apiJson<GuardrailsListResponse>(`/api/guardrails?projectId=${encodeURIComponent(projectId)}`),

  createGuardrail: (input: CreateGuardrailInput) =>
    apiJson<GuardrailResponse>("/api/guardrails", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  activateGuardrail: (id: string) =>
    apiJson<GuardrailResponse>(`/api/guardrails/${id}/activate`, { method: "POST" }),

  retireGuardrail: (id: string, reason: string) =>
    apiJson<GuardrailResponse>(`/api/guardrails/${id}/retire`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),

  supersedeGuardrail: (id: string, input: SupersedeGuardrailInput) =>
    apiJson<GuardrailResponse>(`/api/guardrails/${id}/supersede`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  exportGuardrailsMarkdown: (projectId: string, includeSecurity = false) =>
    apiJson<GuardrailExportResponse>(
      `/api/guardrails/export?projectId=${encodeURIComponent(projectId)}&includeSecurity=${includeSecurity ? "true" : "false"}`,
    ),

  recordResolution: (runId: string, input: CreateResolutionInput) =>
    apiJson<RecordResolutionResponse>(`/api/guardrails/resolutions/${runId}`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
};
