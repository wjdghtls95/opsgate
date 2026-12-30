import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import express, { type NextFunction, type Request, type Response } from "express";
import { securityHeadersMiddleware } from "../common/middlewares/security-headers.middleware.js";
import type { RawBodyRequest } from "../common/types/http.types.js";
import { normalizeException } from "../common/utils/error-normalizer.util.js";
import { ConfigService } from "../config/config.service.js";
import { ErrorLogsRepository } from "../database/repositories/error-logs.repository.js";
import { setupSwagger } from "./swagger.js";

export interface ConfigureAppOptions {
  serveAdmin?: boolean;
  enableSwagger?: boolean;
}

/**
 * Shared Express/Nest security & middleware configuration used identically
 * in production (`main.ts`) and integration tests.
 */
export function configureOpsGateApp(app: INestApplication, options: ConfigureAppOptions = {}): void {
  const config = app.get(ConfigService).value;
  const errorLogs = app.get(ErrorLogsRepository);
  const instance = app.getHttpAdapter().getInstance() as express.Express;

  instance.disable("x-powered-by");
  instance.use(securityHeadersMiddleware);

  // Strict 256KB JSON body limit + rawBody capture for Discord Ed25519 verification
  instance.use(
    express.json({
      limit: "256kb",
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = buf;
      },
    }),
  );

  // Intercept Express body-parser errors (413 Payload Too Large, 400 Malformed JSON)
  // using the exact same error normalizer & error_logs isolation rule as NestJS GlobalExceptionFilter.
  instance.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (!err) {
      return next();
    }

    const traceId = `err_${randomUUID().slice(0, 8)}`;
    const normalized = normalizeException(err);

    try {
      errorLogs.record({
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
      // Never crash middleware if DB logging fails
    }

    res.status(normalized.httpStatus).json({
      error: normalized.publicMessage,
      code: normalized.publicCode,
      traceId,
    });
  });

  if (options.enableSwagger !== false) {
    setupSwagger(app, config.nodeEnv);
  }

  if (options.serveAdmin) {
    mountAdminStaticBundle(instance);
  }
}

function mountAdminStaticBundle(instance: express.Express): void {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const adminDist = resolve(currentDir, "../../../admin/dist");

  if (!existsSync(adminDist)) {
    return;
  }

  instance.use(express.static(adminDist));
  instance.use((req: Request, res: Response, next: NextFunction) => {
    const isSpaNavigation =
      req.method === "GET" &&
      !req.path.startsWith("/api") &&
      !req.path.startsWith("/webhooks") &&
      !req.path.startsWith("/api-docs");

    if (isSpaNavigation) {
      res.sendFile(join(adminDist, "index.html"));
      return;
    }

    next();
  });
}
