import { randomUUID } from "node:crypto";
import { Catch, Inject, type ArgumentsHost, type ExceptionFilter } from "@nestjs/common";
import type { Request, Response } from "express";
import { ErrorLogsRepository } from "../../database/repositories/error-logs.repository.js";
import { normalizeException } from "../utils/error-normalizer.util.js";

/**
 * External vs Internal Error Isolation:
 * - Externally returns ONLY clean status (404 / 500 / 4xx) + traceId (zero stack/SQL leak).
 * - Internally persists full masked diagnostics (layer, exceptionName, internalMessage, stackTrace) to error_logs.
 */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  constructor(@Inject(ErrorLogsRepository) private readonly errorLogs: ErrorLogsRepository) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    const traceId = `err_${randomUUID().slice(0, 8)}`;
    const normalized = normalizeException(exception);

    try {
      this.errorLogs.record({
        traceId,
        projectId: normalized.projectId,
        runId: normalized.runId,
        errorCode: normalized.errorCode,
        httpStatus: normalized.httpStatus,
        layer: normalized.layer,
        exceptionName: normalized.exceptionName,
        internalMessage: normalized.internalMessage,
        stackTrace: normalized.stackTrace,
        requestMethod: req.method,
        requestPath: req.originalUrl ?? req.url,
      });
    } catch {
      // Never crash error handler if DB logging itself fails
    }

    res.status(normalized.httpStatus).json({
      error: normalized.publicMessage,
      code: normalized.publicCode,
      traceId,
    });
  }
}
