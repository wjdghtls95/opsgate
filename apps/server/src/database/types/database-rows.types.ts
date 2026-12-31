export interface CountRow {
  cnt: number;
}

export interface ProjectRow {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  discord_channel_id: string | null;
  notion_database_id: string | null;
  jira_project_key: string | null;
  repo_url: string | null;
  created_at: string;
}

export interface UserRow {
  id: string;
  email: string;
  name: string;
  role: string;
  password_hash: string;
  discord_user_id: string | null;
  created_at: string;
}

export interface PricingRuleRow {
  id: string;
  category: string;
  label: string;
  effort_hours_min: number;
  effort_hours_max: number;
  monthly_cost_krw_min: number;
  monthly_cost_krw_max: number;
  note: string;
}

export interface RunRow {
  id: string;
  project_id: string;
  source: string;
  channel_id: string;
  thread_id: string;
  title: string;
  status: string;
  payload_hash: string;
  dedupe_key: string | null;
  requested_by: string | null;
  publish_targets_json: string | null;
  triage_json: string | null;
  analysis_json: string | null;
  published_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApprovalRow {
  id: string;
  run_id: string;
  payload_hash: string;
  status: string;
  actor: string | null;
  actor_id: string | null;
  self_approved: number | null;
  reason: string | null;
  decided_at: string | null;
  created_at: string;
}

export interface OutboxRow {
  id: string;
  project_id: string;
  idempotency_key: string;
  target: string;
  payload_json: string;
  status: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  next_attempt_at: string;
  created_at: string;
  updated_at: string;
}

export interface ErrorLogRow {
  id: string;
  trace_id: string;
  project_id: string | null;
  run_id: string | null;
  error_code: string;
  http_status: number;
  layer: string;
  exception_name: string;
  internal_message: string;
  stack_trace: string | null;
  request_method: string | null;
  request_path: string | null;
  resolved: number;
  created_at: string;
}
