import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { OutboxJob, OutboxStatus, OutboxTarget } from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import { SqliteClientService } from "../sqlite-client.service.js";
import type { OutboxRow } from "../types/database-rows.types.js";

export interface EnqueueOutboxInput {
  projectId: string;
  idempotencyKey: string;
  target: OutboxTarget;
  payload: unknown;
  maxAttempts?: number;
  initialDelayMs?: number;
}

export interface EnqueueOutboxResult {
  job: OutboxJob;
  deduplicated: boolean;
}

@Injectable()
export class OutboxRepository {
  constructor(@Inject(SqliteClientService) private readonly sqlite: SqliteClientService) {}

  enqueue(input: EnqueueOutboxInput): EnqueueOutboxResult {
    const existing = this.sqlite.db
      .prepare("SELECT * FROM outbox WHERE idempotency_key = ?")
      .get(input.idempotencyKey) as OutboxRow | undefined;

    if (existing) {
      return { job: this.mapRow(existing), deduplicated: true };
    }

    const id = `obx_${randomUUID().slice(0, 8)}`;
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const nextAttemptAt = new Date(nowMs + Math.max(0, input.initialDelayMs ?? 0)).toISOString();

    this.sqlite.db
      .prepare(
        `INSERT INTO outbox (id, project_id, idempotency_key, target, payload_json, status, attempts, max_attempts, next_attempt_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.idempotencyKey,
        input.target,
        JSON.stringify(input.payload),
        input.maxAttempts ?? 4,
        nextAttemptAt,
        now,
        now,
      );

    const created = this.sqlite.db.prepare("SELECT * FROM outbox WHERE id = ?").get(id) as unknown as OutboxRow;

    return { job: this.mapRow(created), deduplicated: false };
  }

  listDue(nowIso: string = new Date().toISOString(), limit = 20): OutboxJob[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM outbox
         WHERE status IN ('pending', 'failed') AND next_attempt_at <= ?
         ORDER BY created_at ASC LIMIT ?`,
      )
      .all(nowIso, limit) as unknown as OutboxRow[];

    return rows.map((row) => this.mapRow(row));
  }

  list(projectId?: string, limit = 50): OutboxJob[] {
    const rows = projectId
      ? (this.sqlite.db
          .prepare("SELECT * FROM outbox WHERE project_id = ? ORDER BY created_at DESC LIMIT ?")
          .all(projectId, limit) as unknown as OutboxRow[])
      : (this.sqlite.db
          .prepare("SELECT * FROM outbox ORDER BY created_at DESC LIMIT ?")
          .all(limit) as unknown as OutboxRow[]);

    return rows.map((row) => this.mapRow(row));
  }

  findById(id: string): OutboxJob | null {
    const row = this.sqlite.db
      .prepare("SELECT * FROM outbox WHERE id = ?")
      .get(id) as OutboxRow | undefined;

    return row ? this.mapRow(row) : null;
  }

  findByIdempotencyKey(idempotencyKey: string): OutboxJob | null {
    const row = this.sqlite.db
      .prepare("SELECT * FROM outbox WHERE idempotency_key = ?")
      .get(idempotencyKey) as OutboxRow | undefined;

    return row ? this.mapRow(row) : null;
  }

  markSent(id: string): void {
    const now = new Date().toISOString();

    this.sqlite.db
      .prepare(
        "UPDATE outbox SET status = 'sent', attempts = attempts + 1, last_error = NULL, updated_at = ? WHERE id = ?",
      )
      .run(now, id);
  }

  claimLease(id: string, leaseMs: number): boolean {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const leaseUntil = new Date(nowMs + Math.max(1_000, leaseMs)).toISOString();

    const result = this.sqlite.db
      .prepare(
        `UPDATE outbox
         SET next_attempt_at = ?, updated_at = ?
         WHERE id = ? AND status IN ('pending', 'failed')`,
      )
      .run(leaseUntil, now, id);

    return result.changes > 0;
  }

  markFailure(id: string, errorMessage: string, backoffMs?: number): OutboxJob {
    const row = this.sqlite.db.prepare("SELECT * FROM outbox WHERE id = ?").get(id) as OutboxRow | undefined;

    if (!row) {
      throw new AppError({
        code: "OUTBOX_NOT_FOUND",
        httpStatus: 404,
        layer: "db:outbox",
        internalMessage: `Outbox job not found: ${id}`,
      });
    }

    const attempts = Number(row.attempts) + 1;
    const maxAttempts = Number(row.max_attempts);
    const status: OutboxStatus = attempts >= maxAttempts ? "dlq" : "failed";
    const delayMs = backoffMs ?? Math.min(60_000, 1000 * 2 ** attempts);
    const nextAttemptAt = new Date(Date.now() + delayMs).toISOString();
    const now = new Date().toISOString();

    this.sqlite.db
      .prepare(
        "UPDATE outbox SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(status, attempts, maskSensitiveData(errorMessage), nextAttemptAt, now, id);

    const updated = this.sqlite.db.prepare("SELECT * FROM outbox WHERE id = ?").get(id) as unknown as OutboxRow;

    return this.mapRow(updated);
  }

  /**
   * Immediately halts automatic retries by moving the job to `dlq`.
   * Used when remote mutation outcome is uncertain (e.g. timeout after send) to prevent duplicate external creation.
   */
  markDeadLetter(id: string, errorMessage: string): OutboxJob {
    const row = this.sqlite.db.prepare("SELECT * FROM outbox WHERE id = ?").get(id) as OutboxRow | undefined;

    if (!row) {
      throw new AppError({
        code: "OUTBOX_NOT_FOUND",
        httpStatus: 404,
        layer: "db:outbox",
        internalMessage: `Outbox job not found on markDeadLetter: ${id}`,
      });
    }

    const attempts = Number(row.attempts) + 1;
    const now = new Date().toISOString();

    this.sqlite.db
      .prepare(
        "UPDATE outbox SET status = 'dlq', attempts = ?, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(attempts, maskSensitiveData(errorMessage), now, now, id);

    const updated = this.sqlite.db.prepare("SELECT * FROM outbox WHERE id = ?").get(id) as unknown as OutboxRow;

    return this.mapRow(updated);
  }

  /**
   * Releases an in-flight lease cleanly during graceful shutdown so the next startup resumes immediately
   * without counting as a failure or waiting for lease expiry.
   */
  releaseForImmediateRetry(id: string): void {
    const now = new Date().toISOString();

    this.sqlite.db
      .prepare(
        "UPDATE outbox SET status = 'pending', next_attempt_at = ?, updated_at = ? WHERE id = ? AND status IN ('pending', 'failed')",
      )
      .run(now, now, id);
  }

  requeueDlqJob(id: string): OutboxJob {
    const existing = this.sqlite.db.prepare("SELECT * FROM outbox WHERE id = ?").get(id) as OutboxRow | undefined;

    if (!existing) {
      throw new AppError({
        code: "OUTBOX_NOT_FOUND",
        httpStatus: 404,
        layer: "db:outbox",
        internalMessage: `Outbox job not found on requeue: ${id}`,
      });
    }

    if (existing.status !== "failed" && existing.status !== "dlq") {
      throw new AppError({
        code: "OUTBOX_NOT_RETRYABLE",
        httpStatus: 409,
        layer: "db:outbox",
        internalMessage: `Outbox job ${id} cannot be retried from status '${existing.status}'`,
        publicMessage: `실패(failed) 또는 DLQ 상태의 작업만 재시도할 수 있습니다 (현재: ${existing.status})`,
      });
    }

    const now = new Date().toISOString();

    this.sqlite.db
      .prepare(
        "UPDATE outbox SET status = 'pending', attempts = 0, last_error = NULL, next_attempt_at = ?, updated_at = ? WHERE id = ? AND status IN ('failed', 'dlq')",
      )
      .run(now, now, id);

    const updated = this.sqlite.db.prepare("SELECT * FROM outbox WHERE id = ?").get(id) as unknown as OutboxRow;

    return this.mapRow(updated);
  }

  private mapRow(row: OutboxRow): OutboxJob {
    return {
      id: row.id,
      projectId: row.project_id,
      idempotencyKey: row.idempotency_key,
      target: row.target as OutboxTarget,
      payloadJson: row.payload_json,
      status: row.status as OutboxStatus,
      attempts: Number(row.attempts),
      maxAttempts: Number(row.max_attempts),
      lastError: row.last_error ?? null,
      nextAttemptAt: row.next_attempt_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
