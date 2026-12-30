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
    const now = new Date().toISOString();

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
        now,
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

  markSent(id: string): void {
    const now = new Date().toISOString();

    this.sqlite.db
      .prepare(
        "UPDATE outbox SET status = 'sent', attempts = attempts + 1, last_error = NULL, updated_at = ? WHERE id = ?",
      )
      .run(now, id);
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

  requeueDlqJob(id: string): OutboxJob {
    const now = new Date().toISOString();

    const result = this.sqlite.db
      .prepare(
        "UPDATE outbox SET status = 'pending', attempts = 0, last_error = NULL, next_attempt_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(now, now, id);

    if (result.changes === 0) {
      throw new AppError({
        code: "OUTBOX_NOT_FOUND",
        httpStatus: 404,
        layer: "db:outbox",
        internalMessage: `Outbox job not found on requeue: ${id}`,
      });
    }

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
