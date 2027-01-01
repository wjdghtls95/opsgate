import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type {
  AnalysisReport,
  ApprovalDecision,
  ApprovalRecord,
  ApprovalStatus,
  EventSource,
  PublishedLinks,
  PublishTargets,
  RunRecord,
  RunStatus,
  TriageResult,
} from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { SqliteClientService } from "../sqlite-client.service.js";
import type { ApprovalRow, RunRow } from "../types/database-rows.types.js";
import { ProjectsRepository } from "./projects.repository.js";

export interface CreateRunInput {
  projectId: string;
  source: EventSource;
  channelId: string;
  threadId: string;
  title: string;
  payloadHash: string;
  dedupeKey?: string;
  requestedBy?: string | null;
  publishTargets?: PublishTargets | null;
  status?: RunStatus;
}

export interface UpdateRunPatch {
  status?: RunStatus;
  payloadHash?: string;
  dedupeKey?: string;
  publishTargets?: PublishTargets | null;
  appliedGuardrailIds?: string[];
  triage?: TriageResult;
  analysis?: AnalysisReport;
  published?: PublishedLinks;
}

export interface DecideApprovalOptions {
  runId: string;
  decision: ApprovalDecision;
  actor: string;
  actorId?: string | null;
  selfApproved?: boolean | null;
  reason?: string;
  expectedHash: string;
}

@Injectable()
export class RunsRepository {
  constructor(
    @Inject(SqliteClientService) private readonly sqlite: SqliteClientService,
    @Inject(ProjectsRepository) private readonly projects: ProjectsRepository,
  ) {}

  findRecentByDedupeKey(projectId: string, dedupeKey: string): RunRecord | null {
    const row = this.sqlite.db
      .prepare("SELECT * FROM runs WHERE project_id = ? AND dedupe_key = ? ORDER BY created_at DESC LIMIT 1")
      .get(projectId, dedupeKey) as RunRow | undefined;

    return row ? this.mapRun(row) : null;
  }

  searchHistory(projectId: string, keyword: string, limit = 5, excludeRunId?: string): RunRecord[] {
    const rows = excludeRunId
      ? (this.sqlite.db
          .prepare(
            `SELECT * FROM runs
             WHERE project_id = ? AND status = 'published' AND id != ?
               AND (title LIKE ? OR triage_json LIKE ?)
             ORDER BY created_at DESC LIMIT ?`,
          )
          .all(projectId, excludeRunId, `%${keyword}%`, `%${keyword}%`, limit) as unknown as RunRow[])
      : (this.sqlite.db
          .prepare(
            `SELECT * FROM runs
             WHERE project_id = ? AND status = 'published'
               AND (title LIKE ? OR triage_json LIKE ?)
             ORDER BY created_at DESC LIMIT ?`,
          )
          .all(projectId, `%${keyword}%`, `%${keyword}%`, limit) as unknown as RunRow[]);

    return rows.map((row) => this.mapRun(row));
  }

  create(input: CreateRunInput): RunRecord {
    const project = this.projects.findById(input.projectId);

    if (!project) {
      throw new AppError({
        code: "PROJECT_NOT_FOUND",
        httpStatus: 404,
        layer: "db:runs",
        internalMessage: `Attempted to create run for unknown projectId: ${input.projectId}`,
        projectId: input.projectId,
      });
    }

    const id = `run_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    this.sqlite.db
      .prepare(
        `INSERT INTO runs (id, project_id, source, channel_id, thread_id, title, status, payload_hash, dedupe_key, requested_by, publish_targets_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.source,
        input.channelId,
        input.threadId,
        input.title,
        input.status ?? "triaged",
        input.payloadHash,
        input.dedupeKey ?? null,
        input.requestedBy ?? null,
        input.publishTargets ? JSON.stringify(input.publishTargets) : null,
        now,
        now,
      );

    return this.findById(id)!;
  }

  update(id: string, patch: UpdateRunPatch): RunRecord {
    const existing = this.findById(id);

    if (!existing) {
      throw new AppError({
        code: "RUN_NOT_FOUND",
        httpStatus: 404,
        layer: "db:runs",
        internalMessage: `Run not found on update: ${id}`,
        runId: id,
      });
    }

    const now = new Date().toISOString();
    const nextHash = patch.payloadHash ?? existing.payloadHash;

    if (patch.payloadHash && patch.payloadHash !== existing.payloadHash) {
      this.sqlite.db
        .prepare(
          `UPDATE approvals SET status = 'invalidated', reason = '내용 해시 변경으로 기존 승인 무효화'
           WHERE run_id = ? AND status IN ('pending', 'held', 'approved')`,
        )
        .run(id);
    }

    const publishTargetsJson =
      patch.publishTargets !== undefined
        ? patch.publishTargets
          ? JSON.stringify(patch.publishTargets)
          : null
        : existing.publishTargets
          ? JSON.stringify(existing.publishTargets)
          : null;
    const appliedGuardrailIdsJson =
      patch.appliedGuardrailIds !== undefined
        ? JSON.stringify(patch.appliedGuardrailIds)
        : existing.appliedGuardrailIds.length > 0
          ? JSON.stringify(existing.appliedGuardrailIds)
          : null;
    const triageJson = patch.triage
      ? JSON.stringify(patch.triage)
      : existing.triage
        ? JSON.stringify(existing.triage)
        : null;
    const analysisJson = patch.analysis
      ? JSON.stringify(patch.analysis)
      : existing.analysis
        ? JSON.stringify(existing.analysis)
        : null;
    const publishedJson = patch.published
      ? JSON.stringify(patch.published)
      : existing.published
        ? JSON.stringify(existing.published)
        : null;

    this.sqlite.db
      .prepare(
        `UPDATE runs
         SET status = ?, payload_hash = ?, dedupe_key = COALESCE(?, dedupe_key),
             publish_targets_json = ?, applied_guardrail_ids_json = ?,
             triage_json = ?, analysis_json = ?, published_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.status ?? existing.status,
        nextHash,
        patch.dedupeKey ?? null,
        publishTargetsJson,
        appliedGuardrailIdsJson,
        triageJson,
        analysisJson,
        publishedJson,
        now,
        id,
      );

    return this.findById(id)!;
  }

  findById(id: string): RunRecord | null {
    const row = this.sqlite.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as RunRow | undefined;
    return row ? this.mapRun(row) : null;
  }

  list(projectId?: string, limit = 50): RunRecord[] {
    // Always surface all actionable runs (awaiting_approval / held / publish_uncertain) first
    // so alert spikes never push pending approvals off the console, followed by up to `limit` other recent runs.
    const actionableRows = projectId
      ? (this.sqlite.db
          .prepare(
            `SELECT * FROM runs
             WHERE project_id = ? AND status IN ('awaiting_approval', 'held', 'publish_uncertain')
             ORDER BY created_at DESC`,
          )
          .all(projectId) as unknown as RunRow[])
      : (this.sqlite.db
          .prepare(
            `SELECT * FROM runs
             WHERE status IN ('awaiting_approval', 'held', 'publish_uncertain')
             ORDER BY created_at DESC`,
          )
          .all() as unknown as RunRow[]);

    const otherRows = projectId
      ? (this.sqlite.db
          .prepare(
            `SELECT * FROM runs
             WHERE project_id = ? AND status NOT IN ('awaiting_approval', 'held', 'publish_uncertain')
             ORDER BY created_at DESC LIMIT ?`,
          )
          .all(projectId, limit) as unknown as RunRow[])
      : (this.sqlite.db
          .prepare(
            `SELECT * FROM runs
             WHERE status NOT IN ('awaiting_approval', 'held', 'publish_uncertain')
             ORDER BY created_at DESC LIMIT ?`,
          )
          .all(limit) as unknown as RunRow[]);

    return [...actionableRows, ...otherRows].map((row) => this.mapRun(row));
  }

  /**
   * Finds runs left in `approved` state with a persisted `inFlightStep` marker
   * (indicating an abrupt SIGKILL / OOM / power-loss crash during an external publish call).
   */
  listApprovedWithInFlightStep(): RunRecord[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM runs
         WHERE status = 'approved'
           AND published_json IS NOT NULL
           AND published_json LIKE '%"inFlightStep"%'`,
      )
      .all() as unknown as RunRow[];

    return rows.map((row) => this.mapRun(row)).filter((run) => Boolean(run.published?.inFlightStep));
  }

  createApprovalLedger(runId: string, payloadHash: string): ApprovalRecord {
    const id = `apr_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    this.sqlite.db
      .prepare(
        `INSERT INTO approvals (id, run_id, payload_hash, status, created_at)
         VALUES (?, ?, ?, 'pending', ?)`,
      )
      .run(id, runId, payloadHash, now);

    return this.findLatestApproval(runId)!;
  }

  findLatestApproval(runId: string): ApprovalRecord | null {
    const row = this.sqlite.db
      .prepare("SELECT * FROM approvals WHERE run_id = ? ORDER BY created_at DESC LIMIT 1")
      .get(runId) as ApprovalRow | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      runId: row.run_id,
      payloadHash: row.payload_hash,
      status: row.status as ApprovalStatus,
      actor: row.actor ?? null,
      actorId: row.actor_id ?? null,
      selfApproved: row.self_approved === null || row.self_approved === undefined ? null : row.self_approved === 1,
      reason: row.reason ?? null,
      decidedAt: row.decided_at ?? null,
      createdAt: row.created_at,
    };
  }

  decideApproval(options: DecideApprovalOptions): ApprovalRecord {
    const { runId, decision, actor, actorId, selfApproved, reason, expectedHash } = options;
    const run = this.findById(runId);

    if (!run) {
      throw new AppError({
        code: "RUN_NOT_FOUND",
        httpStatus: 404,
        layer: "db:approvals",
        internalMessage: `Approval attempted on missing run: ${runId}`,
        runId,
      });
    }

    const latest = this.findLatestApproval(runId);

    if (!latest) {
      throw new AppError({
        code: "APPROVAL_MISSING",
        httpStatus: 409,
        layer: "db:approvals",
        internalMessage: `No approval ledger row for run: ${runId}`,
        publicMessage: "승인 대기 기록이 없습니다",
        projectId: run.projectId,
        runId,
      });
    }

    if (latest.status !== "pending" && latest.status !== "held") {
      throw new AppError({
        code: "APPROVAL_NOT_PENDING",
        httpStatus: 409,
        layer: "db:approvals",
        internalMessage: `Approval ledger status is '${latest.status}', expected 'pending' or 'held'`,
        publicMessage: `이미 처리되었거나 무효화된 승인입니다 (${latest.status})`,
        projectId: run.projectId,
        runId,
      });
    }

    const normalizedExpectedHash = expectedHash?.trim();
    if (!normalizedExpectedHash) {
      throw new AppError({
        code: "APPROVAL_HASH_REQUIRED",
        httpStatus: 400,
        layer: "db:approvals",
        internalMessage: `Missing expectedHash on approval decision for run: ${runId}`,
        publicMessage: "승인 대상 검증을 위해 expectedHash 전달이 필수입니다",
        projectId: run.projectId,
        runId,
      });
    }

    if (normalizedExpectedHash !== latest.payloadHash) {
      throw new AppError({
        code: "APPROVAL_HASH_MISMATCH",
        httpStatus: 409,
        layer: "db:approvals",
        internalMessage: `Hash mismatch: expected=${normalizedExpectedHash}, ledger=${latest.payloadHash}`,
        publicMessage: "승인 대상 내용이 변경되어 해시가 일치하지 않습니다",
        projectId: run.projectId,
        runId,
      });
    }

    if (run.payloadHash !== latest.payloadHash) {
      throw new AppError({
        code: "APPROVAL_STALE_PAYLOAD",
        httpStatus: 409,
        layer: "db:approvals",
        internalMessage: `Run payloadHash=${run.payloadHash} diverged from ledger=${latest.payloadHash}`,
        publicMessage: "승인 요청 이후 내용이 변경되어 다시 검토해야 합니다",
        projectId: run.projectId,
        runId,
      });
    }

    if (decision === "rejected" && (!reason || !reason.trim())) {
      throw new AppError({
        code: "APPROVAL_REASON_REQUIRED",
        httpStatus: 400,
        layer: "db:approvals",
        internalMessage: "Rejection decision missing required reason",
        publicMessage: "거부 시 사유 입력이 필수입니다",
        projectId: run.projectId,
        runId,
      });
    }

    const now = new Date().toISOString();
    const selfApprovedInt =
      selfApproved === null || selfApproved === undefined ? null : selfApproved ? 1 : 0;

    this.sqlite.db
      .prepare(
        `UPDATE approvals
         SET status = ?, actor = ?, actor_id = ?, self_approved = ?, reason = ?, decided_at = ?
         WHERE id = ?`,
      )
      .run(decision, actor, actorId ?? null, selfApprovedInt, reason?.trim() || null, now, latest.id);

    this.update(runId, { status: decision });

    return this.findLatestApproval(runId)!;
  }

  private mapRun(row: RunRow): RunRecord {
    return {
      id: row.id,
      projectId: row.project_id,
      source: row.source as EventSource,
      channelId: row.channel_id,
      threadId: row.thread_id,
      title: row.title,
      status: row.status as RunStatus,
      payloadHash: row.payload_hash,
      requestedBy: row.requested_by ?? null,
      publishTargets: row.publish_targets_json ? (JSON.parse(row.publish_targets_json) as PublishTargets) : null,
      appliedGuardrailIds: row.applied_guardrail_ids_json ? (JSON.parse(row.applied_guardrail_ids_json) as string[]) : [],
      triage: row.triage_json ? (JSON.parse(row.triage_json) as TriageResult) : null,
      analysis: row.analysis_json ? (JSON.parse(row.analysis_json) as AnalysisReport) : null,
      published: row.published_json ? (JSON.parse(row.published_json) as PublishedLinks) : null,
      approval: this.findLatestApproval(row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
