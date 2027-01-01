import { AppError } from "../errors/app.error.js";
import { maskSensitiveData } from "./masking.util.js";

const UNCERTAIN_ERROR_NAMES = new Set(["AbortError", "TimeoutError"]);
const UNCERTAIN_ERROR_CODES = new Set([
  "ETIMEDOUT",
  "ECONNRESET",
  "EPIPE",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_ABORTED",
]);
const DEFINITE_NOT_CREATED_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH"]);
const UNCERTAIN_NETWORK_MESSAGE_PATTERN =
  /\b(timeout|timed?\s*out|aborted|abort|socket hang up|econnreset|etimedout|epipe|unexpected end of json|fetch failed)\b/i;

/**
 * Structured HTTP error returned by external publish APIs (Notion/Jira).
 * Enables status-code-based classification instead of fragile substring checks on error bodies.
 */
export class ExternalHttpError extends Error {
  readonly status: number;
  readonly service: "notion" | "jira";

  constructor(service: "notion" | "jira", status: number, snippet: string) {
    const label = service === "notion" ? "Notion" : "Jira";
    super(`${label} API ${status}: ${snippet}`);
    this.name = "ExternalHttpError";
    this.status = status;
    this.service = service;
  }
}

function extractErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") {
    return undefined;
  }

  const record = err as { code?: unknown; cause?: unknown };
  if (typeof record.code === "string" && record.code.length > 0) {
    return record.code;
  }

  if (record.cause && typeof record.cause === "object") {
    const causeCode = (record.cause as { code?: unknown }).code;
    if (typeof causeCode === "string" && causeCode.length > 0) {
      return causeCode;
    }
  }

  return undefined;
}

function extractErrorName(err: unknown): string | undefined {
  if (!err || typeof err !== "object") {
    return undefined;
  }

  const record = err as { name?: unknown; cause?: unknown };
  if (typeof record.name === "string" && UNCERTAIN_ERROR_NAMES.has(record.name)) {
    return record.name;
  }

  if (record.cause && typeof record.cause === "object") {
    const causeName = (record.cause as { name?: unknown }).name;
    if (typeof causeName === "string" && UNCERTAIN_ERROR_NAMES.has(causeName)) {
      return causeName;
    }
  }

  return undefined;
}

/**
 * Classifies whether a publish error leaves remote creation state uncertain:
 * - `AppError`: only `PUBLISH_OUTCOME_UNCERTAIN` is uncertain; `PUBLISH_PREFLIGHT_FAILED` (read-only GETs) is always safe to retry.
 * - `ExternalHttpError`: judged strictly by HTTP status code (502/503/504 gateway/upstream ambiguity -> uncertain;
 *   400/401/403/404/429/500 -> definite not created, even if the 400 body mentions the word "timeout").
 * - Network/runtime errors: timeouts, aborts, mid-flight disconnects, and post-2xx JSON SyntaxErrors -> uncertain;
 *   pre-connection failures (ECONNREFUSED, ENOTFOUND, EAI_AGAIN) -> definite not created.
 */
export function isUncertainPublishError(err: unknown): boolean {
  if (err instanceof AppError) {
    return err.code === "PUBLISH_OUTCOME_UNCERTAIN";
  }

  if (err instanceof ExternalHttpError) {
    return err.status === 502 || err.status === 503 || err.status === 504;
  }

  const code = extractErrorCode(err);
  if (code && DEFINITE_NOT_CREATED_CODES.has(code)) {
    return false;
  }

  if (extractErrorName(err)) {
    return true;
  }

  if (code && UNCERTAIN_ERROR_CODES.has(code)) {
    return true;
  }

  if (err instanceof SyntaxError) {
    return true;
  }

  const message = err instanceof Error ? err.message : String(err ?? "");
  return UNCERTAIN_NETWORK_MESSAGE_PATTERN.test(message);
}

export function toUncertainPublishError(
  target: "notion" | "jira",
  runId: string,
  projectId: string,
  err: unknown,
  stepLabel?: string,
): AppError {
  if (err instanceof AppError && err.code === "PUBLISH_OUTCOME_UNCERTAIN") {
    return err;
  }

  const rawMessage = maskSensitiveData(err instanceof Error ? err.message : String(err));
  const targetLabel = target === "notion" ? "Notion 문서" : `Jira 티켓${stepLabel ? ` (${stepLabel})` : ""}`;

  return new AppError({
    code: "PUBLISH_OUTCOME_UNCERTAIN",
    httpStatus: 504,
    layer: "service:publisher",
    internalMessage: `Uncertain ${target} publish outcome for run ${runId}${stepLabel ? ` [${stepLabel}]` : ""}: ${rawMessage}`,
    publicMessage: `${targetLabel} 생성 요청 결과를 확인할 수 없습니다. 중복 생성 방지를 위해 자동 재시도를 중단했습니다. 외부 서비스 확인 후 어드민에서 이미 생성된 키/URL을 기록하거나 수동 재시도하세요`,
    projectId,
    runId,
  });
}
