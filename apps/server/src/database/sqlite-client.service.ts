import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import type { AnalysisReport, PublishTargets } from "@opsgate/shared";
import { computePublishHash } from "../common/utils/publish-hash.util.js";
import { ConfigService } from "../config/config.service.js";
import type { OpsGateConfig } from "../config/config.types.js";
import { DEFAULT_PRICING_RULES } from "./pricing-rules.seed.js";

export const LATEST_SCHEMA_VERSION = 3;

interface TableColumnInfoRow {
  name: string;
}

interface PendingBackfillRow {
  id: string;
  project_id: string;
  title: string;
  analysis_json: string | null;
  notion_database_id: string | null;
  jira_project_key: string | null;
}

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
export class SqliteClientService implements OnApplicationShutdown {
  private readonly logger = new Logger(SqliteClientService.name);
  private inTransaction = false;
  readonly db: DatabaseSync;

  constructor(@Inject(ConfigService) configService: ConfigService) {
    const config = configService.value;
    const dbPath = config.dbPath;
    const existedBeforeOpen = dbPath !== ":memory:" && existsSync(dbPath);

    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.migrate(dbPath, existedBeforeOpen, config);
    this.seedDefaults();
  }

  /**
   * Close SQLite only during NestJS's final `onApplicationShutdown` phase so all
   * `onModuleDestroy` / `beforeApplicationShutdown` drain hooks finish checkpointing first.
   */
  onApplicationShutdown(): void {
    this.close();
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }

  transaction<T>(fn: () => T): T {
    if (this.inTransaction) {
      return fn();
    }

    // Only set inTransaction AFTER BEGIN IMMEDIATE succeeds so a transient SQLITE_BUSY never poisons the flag.
    this.db.exec("BEGIN IMMEDIATE;");
    this.inTransaction = true;

    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // ignore rollback failure if connection already closed
      }
      throw err;
    } finally {
      this.inTransaction = false;
    }
  }

  getSchemaVersion(): number {
    const row = this.db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
    return Number(row?.user_version ?? 0);
  }

  private hasColumn(tableName: string, columnName: string): boolean {
    const columns = this.db.prepare(`PRAGMA table_info(${tableName})`).all() as unknown as TableColumnInfoRow[];
    return columns.some((column) => column.name === columnName);
  }

  private hasExistingData(): boolean {
    const tableRow = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'runs', 'projects') LIMIT 1")
      .get() as { name?: string } | undefined;

    if (!tableRow?.name) {
      return false;
    }

    for (const table of ["users", "runs"]) {
      const exists = this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table) as { name?: string } | undefined;
      if (exists?.name) {
        const countRow = this.db.prepare(`SELECT COUNT(*) as cnt FROM ${table}`).get() as { cnt?: number } | undefined;
        if (Number(countRow?.cnt ?? 0) > 0) {
          return true;
        }
      }
    }

    return false;
  }

  private createPreMigrationBackup(dbPath: string, currentVersion: number): string {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = `${dbPath}.bak-v${currentVersion}-${stamp}.sqlite`;
    const escapedPath = backupPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escapedPath}';`);
    return backupPath;
  }

  private migrate(dbPath: string, existedBeforeOpen: boolean, config: OpsGateConfig): void {
    const currentVersion = this.getSchemaVersion();

    if (currentVersion > LATEST_SCHEMA_VERSION) {
      throw new Error(
        `FATAL: Database schema version (${currentVersion}) is newer than this OpsGate build (${LATEST_SCHEMA_VERSION}). ` +
          "Refusing to boot to prevent data corruption. Upgrade OpsGate or restore a matching backup.",
      );
    }

    if (currentVersion === LATEST_SCHEMA_VERSION) {
      return;
    }

    if (existedBeforeOpen && dbPath !== ":memory:" && this.hasExistingData()) {
      const backupPath = this.createPreMigrationBackup(dbPath, currentVersion);
      if (config.nodeEnv !== "test") {
        this.logger.log(`[DB Migration] Created pre-migration backup: ${backupPath}`);
      }
    }

    if (currentVersion < 1) {
      this.applyMigrationV1(config);
    }

    if (currentVersion < 2) {
      this.applyMigrationV2();
    }

    if (currentVersion < 3) {
      this.applyMigrationV3();
    }
  }

  private applyMigrationV1(config: OpsGateConfig): void {
    this.transaction(() => {
      this.db.exec(SCHEMA_SQL);

      if (!this.hasColumn("runs", "requested_by")) {
        this.db.exec("ALTER TABLE runs ADD COLUMN requested_by TEXT;");
      }
      if (!this.hasColumn("runs", "publish_targets_json")) {
        this.db.exec("ALTER TABLE runs ADD COLUMN publish_targets_json TEXT;");
      }
      if (!this.hasColumn("approvals", "actor_id")) {
        this.db.exec("ALTER TABLE approvals ADD COLUMN actor_id TEXT;");
      }
      if (!this.hasColumn("approvals", "self_approved")) {
        this.db.exec("ALTER TABLE approvals ADD COLUMN self_approved INTEGER;");
      }
      if (!this.hasColumn("users", "discord_user_id")) {
        this.db.exec("ALTER TABLE users ADD COLUMN discord_user_id TEXT;");
      }

      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_discord_user_id ON users(discord_user_id) WHERE discord_user_id IS NOT NULL;",
      );

      // Recompute publish hashes and snapshot targets for existing unapproved ('awaiting_approval' / 'held') runs.
      // Already approved/published/rejected runs and their queued publish jobs remain untouched.
      const pendingRuns = this.db
        .prepare(
          `SELECT r.id, r.project_id, r.title, r.analysis_json, p.notion_database_id, p.jira_project_key
           FROM runs r
           LEFT JOIN projects p ON p.id = r.project_id
           WHERE r.status IN ('awaiting_approval', 'held') AND r.analysis_json IS NOT NULL`,
        )
        .all() as unknown as PendingBackfillRow[];

      const updateRunStmt = this.db.prepare(
        "UPDATE runs SET publish_targets_json = ?, payload_hash = ? WHERE id = ?",
      );
      const updateLedgerStmt = this.db.prepare(
        `UPDATE approvals
         SET payload_hash = ?
         WHERE id = (
           SELECT id FROM approvals
           WHERE run_id = ? AND status IN ('pending', 'held')
           ORDER BY created_at DESC LIMIT 1
         )`,
      );

      const invalidateLedgerStmt = this.db.prepare(
        `UPDATE approvals
         SET status = 'invalidated', reason = '마이그레이션 중 손상된 분석 데이터로 무효화됨'
         WHERE run_id = ? AND status IN ('pending', 'held')`,
      );

      for (const row of pendingRuns) {
        if (!row.analysis_json) {
          continue;
        }
        try {
          const analysis = JSON.parse(row.analysis_json) as AnalysisReport;
          if (!analysis || !Array.isArray(analysis.actionItems) || !Array.isArray(analysis.decisions) || !analysis.estimate || !analysis.visual) {
            throw new Error("Malformed legacy analysis_json structure");
          }
          const publishTargets: PublishTargets = {
            notionDatabaseId: row.notion_database_id?.trim() || config.notionDatabaseId?.trim() || null,
            jiraProjectKey: row.jira_project_key?.trim() || config.jiraProjectKey?.trim() || null,
          };
          const nextHash = computePublishHash({
            title: row.title,
            analysis,
            publishTargets,
          });

          updateRunStmt.run(JSON.stringify(publishTargets), nextHash, row.id);
          updateLedgerStmt.run(nextHash, row.id);
        } catch {
          invalidateLedgerStmt.run(row.id);
        }
      }

      this.db.exec("PRAGMA user_version = 1;");
    });
  }

  private applyMigrationV2(): void {
    this.transaction(() => {
      if (!this.hasColumn("runs", "applied_guardrail_ids_json")) {
        this.db.exec("ALTER TABLE runs ADD COLUMN applied_guardrail_ids_json TEXT;");
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS run_resolutions (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
          root_cause TEXT NOT NULL,
          fix_summary TEXT NOT NULL,
          evidence_url TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS guardrails (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
          source_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
          category TEXT NOT NULL,
          rule_text TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          status TEXT NOT NULL,
          created_by TEXT NOT NULL,
          decided_by TEXT,
          decided_at TEXT,
          review_days INTEGER NOT NULL DEFAULT 90,
          review_at TEXT NOT NULL,
          supersedes_id TEXT REFERENCES guardrails(id) ON DELETE SET NULL,
          retired_by TEXT,
          retired_at TEXT,
          retired_reason TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_guardrails_project_hash_draft
          ON guardrails(project_id, content_hash)
          WHERE status = 'draft';

        CREATE UNIQUE INDEX IF NOT EXISTS idx_guardrails_project_hash_active
          ON guardrails(project_id, content_hash)
          WHERE status = 'active';

        CREATE INDEX IF NOT EXISTS idx_guardrails_project_cat_status
          ON guardrails(project_id, category, status, review_at);
      `);

      // Idempotent column backfill in case an existing dev DB had an earlier pre-release guardrails table
      if (!this.hasColumn("guardrails", "review_days")) {
        this.db.exec("ALTER TABLE guardrails ADD COLUMN review_days INTEGER NOT NULL DEFAULT 90;");
      }
      if (!this.hasColumn("guardrails", "retired_by")) {
        this.db.exec("ALTER TABLE guardrails ADD COLUMN retired_by TEXT;");
      }
      if (!this.hasColumn("guardrails", "retired_at")) {
        this.db.exec("ALTER TABLE guardrails ADD COLUMN retired_at TEXT;");
      }
      this.db.exec("DROP INDEX IF EXISTS idx_guardrails_project_hash_live;");

      this.db.exec("PRAGMA user_version = 2;");
    });
  }

  private applyMigrationV3(): void {
    this.transaction(() => {
      if (!this.hasColumn("projects", "ops_links_json")) {
        this.db.exec("ALTER TABLE projects ADD COLUMN ops_links_json TEXT;");
      }

      this.db.exec("PRAGMA user_version = 3;");
    });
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
