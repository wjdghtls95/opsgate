import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { ErrorLogRecord } from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import { SqliteClientService } from "../sqlite-client.service.js";
import type { ErrorLogRow } from "../types/database-rows.types.js";

export interface RecordErrorLogInput {
  traceId?: string;
  projectId?: string | null;
  runId?: string | null;
  errorCode: string;
  httpStatus: number;
  layer: string;
  exceptionName: string;
  internalMessage: string;
  stackTrace?: string | null;
  requestMethod?: string | null;
  requestPath?: string | null;
}

@Injectable()
export class ErrorLogsRepository {
  constructor(@Inject(SqliteClientService) private readonly sqlite: SqliteClientService) {}

  record(input: RecordErrorLogInput): ErrorLogRecord {
    const id = `elog_${randomUUID().slice(0, 8)}`;
    const traceId = input.traceId ?? `err_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    this.sqlite.db
      .prepare(
        `INSERT INTO error_logs
         (id, trace_id, project_id, run_id, error_code, http_status, layer, exception_name, internal_message, stack_trace, request_method, request_path, resolved, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        id,
        traceId,
        input.projectId ?? null,
        input.runId ?? null,
        input.errorCode,
        input.httpStatus,
        input.layer,
        input.exceptionName,
        maskSensitiveData(input.internalMessage).slice(0, 2000),
        input.stackTrace ? maskSensitiveData(input.stackTrace).slice(0, 4000) : null,
        input.requestMethod ?? null,
        input.requestPath ? input.requestPath.slice(0, 300) : null,
        now,
      );

    const row = this.sqlite.db.prepare("SELECT * FROM error_logs WHERE id = ?").get(id) as unknown as ErrorLogRow;

    return this.mapRow(row);
  }

  list(projectId?: string, limit = 50): ErrorLogRecord[] {
    const rows = projectId
      ? (this.sqlite.db
          .prepare("SELECT * FROM error_logs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?")
          .all(projectId, limit) as unknown as ErrorLogRow[])
      : (this.sqlite.db
          .prepare("SELECT * FROM error_logs ORDER BY created_at DESC LIMIT ?")
          .all(limit) as unknown as ErrorLogRow[]);

    return rows.map((row) => this.mapRow(row));
  }

  findByTraceId(traceId: string): ErrorLogRecord | null {
    const row = this.sqlite.db
      .prepare("SELECT * FROM error_logs WHERE trace_id = ?")
      .get(traceId) as ErrorLogRow | undefined;

    return row ? this.mapRow(row) : null;
  }

  resolve(id: string): ErrorLogRecord {
    const result = this.sqlite.db.prepare("UPDATE error_logs SET resolved = 1 WHERE id = ?").run(id);

    if (result.changes === 0) {
      throw new AppError({
        code: "ERROR_LOG_NOT_FOUND",
        httpStatus: 404,
        layer: "db:errors",
        internalMessage: `Error log not found: ${id}`,
      });
    }

    const row = this.sqlite.db.prepare("SELECT * FROM error_logs WHERE id = ?").get(id) as unknown as ErrorLogRow;

    return this.mapRow(row);
  }

  private mapRow(row: ErrorLogRow): ErrorLogRecord {
    return {
      id: row.id,
      traceId: row.trace_id,
      projectId: row.project_id ?? null,
      runId: row.run_id ?? null,
      errorCode: row.error_code,
      httpStatus: Number(row.http_status),
      layer: row.layer,
      exceptionName: row.exception_name,
      internalMessage: row.internal_message,
      stackTrace: row.stack_trace ?? null,
      requestMethod: row.request_method ?? null,
      requestPath: row.request_path ?? null,
      resolved: Boolean(row.resolved),
      createdAt: row.created_at,
    };
  }
}
