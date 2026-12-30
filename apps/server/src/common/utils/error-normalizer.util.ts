import { HttpException } from "@nestjs/common";
import { AppError } from "../errors/app.error.js";
import type { ExpressBodyParserError } from "../types/http.types.js";

export interface NormalizedError {
  httpStatus: number;
  errorCode: string;
  publicCode: string;
  publicMessage: string;
  layer: string;
  exceptionName: string;
  internalMessage: string;
  stackTrace: string | null;
  projectId: string | null;
  runId: string | null;
}

export function normalizeException(exception: unknown): NormalizedError {
  if (exception instanceof AppError) {
    return applyExternalRedaction({
      httpStatus: exception.httpStatus,
      errorCode: exception.code,
      publicCode: exception.code,
      publicMessage: exception.publicMessage,
      layer: exception.layer,
      exceptionName: exception.name,
      internalMessage: exception.message,
      stackTrace: exception.stack ?? null,
      projectId: exception.projectId ?? null,
      runId: exception.runId ?? null,
    });
  }

  if (exception instanceof HttpException) {
    const httpStatus = exception.getStatus();
    const responseBody = exception.getResponse();
    const internalMessage = typeof responseBody === "string" ? responseBody : JSON.stringify(responseBody);

    return applyExternalRedaction({
      httpStatus,
      errorCode: httpStatus === 404 ? "ERR_NOT_FOUND" : `HTTP_${httpStatus}`,
      publicCode: httpStatus === 404 ? "ERR_NOT_FOUND" : `HTTP_${httpStatus}`,
      publicMessage: httpStatus === 404 ? "Not Found" : httpStatus >= 500 ? "Internal Server Error" : "Bad Request",
      layer: "http:nest",
      exceptionName: exception.name,
      internalMessage,
      stackTrace: exception.stack ?? null,
      projectId: null,
      runId: null,
    });
  }

  if (exception instanceof Error) {
    return normalizeNativeError(exception as ExpressBodyParserError);
  }

  return applyExternalRedaction({
    httpStatus: 500,
    errorCode: "ERR_INTERNAL",
    publicCode: "ERR_INTERNAL",
    publicMessage: "Internal Server Error",
    layer: "unhandled",
    exceptionName: "Error",
    internalMessage: String(exception),
    stackTrace: null,
    projectId: null,
    runId: null,
  });
}

function normalizeNativeError(error: ExpressBodyParserError): NormalizedError {
  const status = error.status ?? error.statusCode;
  const isTooLarge = status === 413 || error.type === "entity.too.large";
  const isMalformed = status === 400 || error.type === "entity.parse.failed" || error instanceof SyntaxError;

  if (isTooLarge) {
    return {
      httpStatus: 413,
      errorCode: "PAYLOAD_TOO_LARGE",
      publicCode: "PAYLOAD_TOO_LARGE",
      publicMessage: "Payload Too Large",
      layer: "middleware:body-limit",
      exceptionName: error.name || "Error",
      internalMessage: error.message || "Payload too large",
      stackTrace: error.stack ?? null,
      projectId: null,
      runId: null,
    };
  }

  if (isMalformed) {
    return {
      httpStatus: 400,
      errorCode: "MALFORMED_JSON",
      publicCode: "MALFORMED_JSON",
      publicMessage: "Invalid JSON payload",
      layer: "middleware:json-parser",
      exceptionName: error.name || "SyntaxError",
      internalMessage: error.message || "Invalid JSON payload",
      stackTrace: error.stack ?? null,
      projectId: null,
      runId: null,
    };
  }

  return applyExternalRedaction({
    httpStatus: 500,
    errorCode: "ERR_INTERNAL",
    publicCode: "ERR_INTERNAL",
    publicMessage: "Internal Server Error",
    layer: "runtime:unhandled",
    exceptionName: error.name || "Error",
    internalMessage: error.message || "Unknown error",
    stackTrace: error.stack ?? null,
    projectId: null,
    runId: null,
  });
}

function applyExternalRedaction(normalized: NormalizedError): NormalizedError {
  if (normalized.httpStatus === 404) {
    return {
      ...normalized,
      publicCode: "ERR_NOT_FOUND",
      publicMessage: "Not Found",
    };
  }

  if (normalized.httpStatus >= 500) {
    return {
      ...normalized,
      publicCode: "ERR_INTERNAL",
      publicMessage: "Internal Server Error",
    };
  }

  return normalized;
}
