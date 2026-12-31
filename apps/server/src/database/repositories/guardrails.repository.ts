import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  detectGuardrailPolicyWarning,
  GUARDRAIL_ACTIVE_CAP_PER_PROJECT,
  GUARDRAIL_DEFAULT_REVIEW_DAYS,
  GUARDRAIL_PROMPT_INJECT_LIMIT,
  type CreateResolutionInput,
  type EventCategory,
  type GuardrailRecord,
  type GuardrailStatus,
  type RunResolutionRecord,
} from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { sha256Hex } from "../../common/utils/crypto.util.js";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import { SqliteClientService } from "../sqlite-client.service.js";
import type { CountRow, GuardrailRow, RunResolutionRow } from "../types/database-rows.types.js";
import { ProjectsRepository } from "./projects.repository.js";
import { RunsRepository } from "./runs.repository.js";

export interface CreateGuardrailDraftOptions {
  projectId: string;
  sourceRunId?: string | null;
  category: EventCategory;
  ruleText: string;
  createdBy: string;
  reviewDays?: number;
  supersedesId?: string | null;
}

function computeNormalizedRuleHash(ruleText: string): string {
  const normalized = ruleText.trim().toLowerCase().replace(/\s+/g, " ");
  return sha256Hex(normalized).slice(0, 32);
}

function computeReviewAtIso(days: number, fromIso = new Date().toISOString()): string {
  return new Date(new Date(fromIso).getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

@Injectable()
export class GuardrailsRepository {
  constructor(
    @Inject(SqliteClientService) private readonly sqlite: SqliteClientService,
    @Inject(ProjectsRepository) private readonly projects: ProjectsRepository,
    @Inject(RunsRepository) private readonly runs: RunsRepository,
  ) {}

  upsertResolution(
    runId: string,
    projectId: string,
    input: CreateResolutionInput,
    createdBy: string,
  ): RunResolutionRecord {
    const existing = this.findResolutionByRunId(runId);
    const now = new Date().toISOString();

    if (existing) {
      this.sqlite.db
        .prepare(
          `UPDATE run_resolutions
           SET root_cause = ?, fix_summary = ?, evidence_url = ?, updated_at = ?
           WHERE run_id = ?`,
        )
        .run(input.rootCause, input.fixSummary, input.evidenceUrl ?? null, now, runId);

      return this.findResolutionByRunId(runId)!;
    }

    const id = `res_${randomUUID().slice(0, 8)}`;
    this.sqlite.db
      .prepare(
        `INSERT INTO run_resolutions
         (id, run_id, project_id, root_cause, fix_summary, evidence_url, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, runId, projectId, input.rootCause, input.fixSummary, input.evidenceUrl ?? null, createdBy, now, now);

    return this.findResolutionByRunId(runId)!;
  }

  findResolutionByRunId(runId: string): RunResolutionRecord | null {
    const row = this.sqlite.db
      .prepare("SELECT * FROM run_resolutions WHERE run_id = ?")
      .get(runId) as RunResolutionRow | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      runId: row.run_id,
      projectId: row.project_id,
      rootCause: row.root_cause,
      fixSummary: row.fix_summary,
      evidenceUrl: row.evidence_url ?? null,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  findById(id: string, nowIso?: string): GuardrailRecord | null {
    const row = this.sqlite.db
      .prepare("SELECT * FROM guardrails WHERE id = ?")
      .get(id) as GuardrailRow | undefined;

    return row ? this.mapGuardrail(row, nowIso) : null;
  }

  listByProject(projectId: string, status?: GuardrailStatus, nowIso?: string): GuardrailRecord[] {
    const rows = status
      ? (this.sqlite.db
          .prepare("SELECT * FROM guardrails WHERE project_id = ? AND status = ? ORDER BY created_at DESC")
          .all(projectId, status) as unknown as GuardrailRow[])
      : (this.sqlite.db
          .prepare("SELECT * FROM guardrails WHERE project_id = ? ORDER BY created_at DESC")
          .all(projectId) as unknown as GuardrailRow[]);

    return rows.map((row) => this.mapGuardrail(row, nowIso));
  }

  countActive(projectId: string, nowIso = new Date().toISOString()): number {
    const row = this.sqlite.db
      .prepare(
        "SELECT COUNT(*) as cnt FROM guardrails WHERE project_id = ? AND status = 'active' AND review_at > ?",
      )
      .get(projectId, nowIso) as unknown as CountRow;
    return Number(row.cnt);
  }

  listActiveForPrompt(
    projectId: string,
    category: EventCategory,
    limit = GUARDRAIL_PROMPT_INJECT_LIMIT,
    nowIso = new Date().toISOString(),
  ): GuardrailRecord[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM guardrails
         WHERE project_id = ? AND category = ? AND status = 'active' AND review_at > ?
         ORDER BY COALESCE(decided_at, created_at) DESC
         LIMIT ?`,
      )
      .all(projectId, category, nowIso, limit) as unknown as GuardrailRow[];

    return rows.map((row) => this.mapGuardrail(row, nowIso));
  }

  listActiveForExport(
    projectId: string,
    includeSecurity = false,
    nowIso = new Date().toISOString(),
  ): { rules: GuardrailRecord[]; excludedSecurityCount: number } {
    const allActive = this.sqlite.db
      .prepare(
        `SELECT * FROM guardrails
         WHERE project_id = ? AND status = 'active' AND review_at > ?
         ORDER BY category ASC, COALESCE(decided_at, created_at) DESC`,
      )
      .all(projectId, nowIso) as unknown as GuardrailRow[];

    const mapped = allActive.map((row) => this.mapGuardrail(row, nowIso));
    if (includeSecurity) {
      return { rules: mapped, excludedSecurityCount: 0 };
    }

    const securityRules = mapped.filter((rule) => rule.category === "security");
    const safeRules = mapped.filter((rule) => rule.category !== "security");
    return {
      rules: safeRules,
      excludedSecurityCount: securityRules.length,
    };
  }

  createDraft(options: CreateGuardrailDraftOptions): GuardrailRecord {
    const project = this.projects.findById(options.projectId);
    if (!project) {
      throw new AppError({
        code: "PROJECT_NOT_FOUND",
        httpStatus: 404,
        layer: "db:guardrails",
        internalMessage: `Attempted to create guardrail for unknown project: ${options.projectId}`,
        projectId: options.projectId,
      });
    }

    if (options.sourceRunId) {
      const sourceRun = this.runs.findById(options.sourceRunId);
      if (!sourceRun) {
        throw new AppError({
          code: "RUN_NOT_FOUND",
          httpStatus: 404,
          layer: "db:guardrails",
          internalMessage: `Guardrail sourceRunId not found: ${options.sourceRunId}`,
          publicMessage: "근거 실행(Run)을 찾을 수 없습니다",
          projectId: options.projectId,
          runId: options.sourceRunId,
        });
      }
      if (sourceRun.projectId !== options.projectId) {
        throw new AppError({
          code: "GUARDRAIL_SOURCE_PROJECT_MISMATCH",
          httpStatus: 400,
          layer: "db:guardrails",
          internalMessage: `Guardrail sourceRunId ${options.sourceRunId} belongs to ${sourceRun.projectId}, not ${options.projectId}`,
          publicMessage: "다른 프로젝트의 실행(Run)을 근거로 연결할 수 없습니다",
          projectId: options.projectId,
          runId: options.sourceRunId,
        });
      }
    }

    const cleanRule = options.ruleText.normalize("NFKC").trim();
    if (maskSensitiveData(cleanRule) !== cleanRule) {
      throw new AppError({
        code: "GUARDRAIL_SENSITIVE_DATA",
        httpStatus: 400,
        layer: "db:guardrails",
        internalMessage: `Rejected guardrail draft containing unmasked PII or secret in project ${options.projectId}`,
        publicMessage: "재발 방지 규칙에는 개인정보(전화번호·이메일)나 시크릿/토큰을 포함할 수 없습니다",
        projectId: options.projectId,
      });
    }

    const contentHash = computeNormalizedRuleHash(cleanRule);

    // Block duplicates against existing drafts always; against active rules UNLESS explicitly superseding that rule.
    const duplicate = this.sqlite.db
      .prepare(
        "SELECT id, status FROM guardrails WHERE project_id = ? AND content_hash = ? AND status IN ('draft', 'active') LIMIT 1",
      )
      .get(options.projectId, contentHash) as { id?: string; status?: string } | undefined;

    if (
      duplicate?.id &&
      !(duplicate.status === "active" && options.supersedesId && options.supersedesId === duplicate.id)
    ) {
      throw new AppError({
        code: "GUARDRAIL_DUPLICATE",
        httpStatus: 409,
        layer: "db:guardrails",
        internalMessage: `Duplicate guardrail rule in project ${options.projectId} (existing=${duplicate.id})`,
        publicMessage: "같은 내용의 재발 방지 규칙이 이미 등록되어 있습니다",
        projectId: options.projectId,
      });
    }

    const id = `grd_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const reviewDays = options.reviewDays ?? GUARDRAIL_DEFAULT_REVIEW_DAYS;
    const reviewAt = computeReviewAtIso(reviewDays, now);

    this.sqlite.db
      .prepare(
        `INSERT INTO guardrails
         (id, project_id, source_run_id, category, rule_text, content_hash, status, created_by, review_days, review_at, supersedes_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        options.projectId,
        options.sourceRunId ?? null,
        options.category,
        cleanRule,
        contentHash,
        options.createdBy,
        reviewDays,
        reviewAt,
        options.supersedesId ?? null,
        now,
        now,
      );

    return this.findById(id)!;
  }

  activate(id: string, decidedBy: string, nowIso = new Date().toISOString()): GuardrailRecord {
    return this.sqlite.transaction(() => {
      const target = this.findById(id, nowIso);

      if (!target) {
        throw new AppError({
          code: "GUARDRAIL_NOT_FOUND",
          httpStatus: 404,
          layer: "db:guardrails",
          internalMessage: `Guardrail not found on activate: ${id}`,
        });
      }

      if (target.status !== "draft") {
        throw new AppError({
          code: "GUARDRAIL_NOT_DRAFT",
          httpStatus: 409,
          layer: "db:guardrails",
          internalMessage: `Guardrail ${id} has status '${target.status}', expected 'draft'`,
          publicMessage: `초안(draft) 상태의 규칙만 확정할 수 있습니다 (현재: ${target.status})`,
          projectId: target.projectId,
        });
      }

      // If this draft supersedes an active rule, retiring the old one frees its slot & content_hash atomically.
      const supersededActive = target.supersedesId
        ? this.findById(target.supersedesId, nowIso)
        : null;
      const willFreeSlot = Boolean(supersededActive && supersededActive.status === "active" && !supersededActive.isExpired);

      const activeCount = this.countActive(target.projectId, nowIso);
      const effectiveCount = willFreeSlot ? activeCount - 1 : activeCount;

      if (effectiveCount >= GUARDRAIL_ACTIVE_CAP_PER_PROJECT) {
        throw new AppError({
          code: "GUARDRAIL_ACTIVE_CAP_REACHED",
          httpStatus: 409,
          layer: "db:guardrails",
          internalMessage: `Active guardrail cap (${GUARDRAIL_ACTIVE_CAP_PER_PROJECT}) reached for project ${target.projectId}`,
          publicMessage: `프로젝트당 활성 재발 방지 규칙 상한(${GUARDRAIL_ACTIVE_CAP_PER_PROJECT}개)에 도달했습니다. 기존 규칙을 폐기(retire)한 뒤 확정해 주세요`,
          projectId: target.projectId,
        });
      }

      if (supersededActive && supersededActive.status === "active") {
        this.sqlite.db
          .prepare(
            `UPDATE guardrails
             SET status = 'retired', retired_by = ?, retired_at = ?, retired_reason = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(decidedBy, nowIso, `새 규칙(${id})으로 대체됨`, nowIso, supersededActive.id);
      }

      // Compute fresh review_at from activation time so an older draft does not start already expired.
      const freshReviewAt = computeReviewAtIso(target.reviewDays, nowIso);

      this.sqlite.db
        .prepare(
          `UPDATE guardrails
           SET status = 'active', decided_by = ?, decided_at = ?, review_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(decidedBy, nowIso, freshReviewAt, nowIso, id);

      return this.findById(id, nowIso)!;
    });
  }

  retire(id: string, retiredBy: string, reason: string, nowIso = new Date().toISOString()): GuardrailRecord {
    const target = this.findById(id, nowIso);

    if (!target) {
      throw new AppError({
        code: "GUARDRAIL_NOT_FOUND",
        httpStatus: 404,
        layer: "db:guardrails",
        internalMessage: `Guardrail not found on retire: ${id}`,
      });
    }

    if (target.status === "retired") {
      throw new AppError({
        code: "GUARDRAIL_ALREADY_RETIRED",
        httpStatus: 409,
        layer: "db:guardrails",
        internalMessage: `Guardrail ${id} is already retired`,
        publicMessage: "이미 폐기된 재발 방지 규칙입니다",
        projectId: target.projectId,
      });
    }

    // Preserve original decided_by/decided_at audit record when retiring an active rule.
    this.sqlite.db
      .prepare(
        `UPDATE guardrails
         SET status = 'retired', retired_by = ?, retired_at = ?, retired_reason = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(retiredBy, nowIso, reason.trim(), nowIso, id);

    return this.findById(id, nowIso)!;
  }

  supersede(
    existingId: string,
    options: { ruleText: string; category?: EventCategory; reviewDays?: number; createdBy: string },
  ): GuardrailRecord {
    const existing = this.findById(existingId);

    if (!existing) {
      throw new AppError({
        code: "GUARDRAIL_NOT_FOUND",
        httpStatus: 404,
        layer: "db:guardrails",
        internalMessage: `Guardrail not found on supersede: ${existingId}`,
      });
    }

    return this.createDraft({
      projectId: existing.projectId,
      sourceRunId: existing.sourceRunId,
      category: options.category ?? existing.category,
      ruleText: options.ruleText,
      createdBy: options.createdBy,
      reviewDays: options.reviewDays,
      supersedesId: existing.id,
    });
  }

  private mapGuardrail(row: GuardrailRow, nowIso = new Date().toISOString()): GuardrailRecord {
    const nowMs = new Date(nowIso).getTime();
    const reviewMs = new Date(row.review_at).getTime();

    return {
      id: row.id,
      projectId: row.project_id,
      sourceRunId: row.source_run_id ?? null,
      category: row.category as EventCategory,
      ruleText: row.rule_text,
      contentHash: row.content_hash,
      status: row.status as GuardrailStatus,
      createdBy: row.created_by,
      decidedBy: row.decided_by ?? null,
      decidedAt: row.decided_at ?? null,
      reviewDays: Number(row.review_days ?? GUARDRAIL_DEFAULT_REVIEW_DAYS),
      reviewAt: row.review_at,
      isExpired: Number.isFinite(reviewMs) ? reviewMs <= nowMs : false,
      policyWarning: detectGuardrailPolicyWarning(row.rule_text),
      supersedesId: row.supersedes_id ?? null,
      retiredBy: row.retired_by ?? null,
      retiredAt: row.retired_at ?? null,
      retiredReason: row.retired_reason ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
