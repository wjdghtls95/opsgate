import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "../config/config.service.js";
import { DEFAULT_PRICING_RULES } from "./pricing-rules.seed.js";

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    discord_channel_id TEXT,
    notion_database_id TEXT,
    jira_project_key TEXT,
    repo_url TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
    source TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    dedupe_key TEXT,
    triage_json TEXT,
    analysis_json TEXT,
    published_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    payload_hash TEXT NOT NULL,
    status TEXT NOT NULL,
    actor TEXT,
    reason TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS outbox (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
    idempotency_key TEXT NOT NULL UNIQUE,
    target TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 4,
    last_error TEXT,
    next_attempt_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pricing_rules (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    label TEXT NOT NULL,
    effort_hours_min REAL NOT NULL,
    effort_hours_max REAL NOT NULL,
    monthly_cost_krw_min INTEGER NOT NULL,
    monthly_cost_krw_max INTEGER NOT NULL,
    note TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS error_logs (
    id TEXT PRIMARY KEY,
    trace_id TEXT NOT NULL UNIQUE,
    project_id TEXT,
    run_id TEXT,
    error_code TEXT NOT NULL,
    http_status INTEGER NOT NULL,
    layer TEXT NOT NULL,
    exception_name TEXT NOT NULL,
    internal_message TEXT NOT NULL,
    stack_trace TEXT,
    request_method TEXT,
    request_path TEXT,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_runs_project_dedupe ON runs(project_id, dedupe_key);
  CREATE INDEX IF NOT EXISTS idx_outbox_status_next ON outbox(status, next_attempt_at);
  CREATE INDEX IF NOT EXISTS idx_errors_created ON error_logs(created_at DESC);
`;

@Injectable()
export class SqliteClientService implements OnModuleDestroy {
  readonly db: DatabaseSync;

  constructor(@Inject(ConfigService) configService: ConfigService) {
    const dbPath = configService.value.dbPath;

    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.migrate();
    this.seedDefaults();
  }

  onModuleDestroy(): void {
    this.close();
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }

  private migrate(): void {
    this.db.exec(SCHEMA_SQL);
  }

  private seedDefaults(): void {
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT OR IGNORE INTO projects (id, slug, name, description, created_at)
         VALUES ('proj_default', 'default', '기본 프로젝트', '기본 OpsGate 관제 프로젝트', ?)`,
      )
      .run(now);

    const insertRule = this.db.prepare(
      `INSERT OR IGNORE INTO pricing_rules
       (id, category, label, effort_hours_min, effort_hours_max, monthly_cost_krw_min, monthly_cost_krw_max, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const rule of DEFAULT_PRICING_RULES) {
      insertRule.run(
        rule.id,
        rule.category,
        rule.label,
        rule.effortHoursMin,
        rule.effortHoursMax,
        rule.monthlyCostKrwMin,
        rule.monthlyCostKrwMax,
        rule.note,
      );
    }
  }
}
