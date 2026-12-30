const API_SECRET_PATTERN =
  /\b(sk-(?:ant-|proj-|live-)?[a-zA-Z0-9_-]{12,}|gh[pousr]_[a-zA-Z0-9]{16,}|(?:secret_|ntn_)[a-zA-Z0-9]{16,}|xox[baprs]-[a-zA-Z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g;
const MOBILE_PHONE_PATTERN = /\b01[016789]-?\d{3,4}-?\d{4}\b/g;
const LANDLINE_PHONE_PATTERN = /\b0\d{1,2}-\d{3,4}-\d{4}\b/g;
const EMAIL_PATTERN = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g;
const KOREAN_RRN_PATTERN = /\b\d{6}-?[1-4]\d{6}\b/g;

/**
 * Masks PII and API secrets before sending text to external LLMs or writing internal error logs.
 */
export function maskSensitiveData(input: string): string {
  return input
    .replace(API_SECRET_PATTERN, "[MASKED_SECRET]")
    .replace(MOBILE_PHONE_PATTERN, "[MASKED_PHONE]")
    .replace(LANDLINE_PHONE_PATTERN, "[MASKED_PHONE]")
    .replace(EMAIL_PATTERN, "[MASKED_EMAIL]")
    .replace(KOREAN_RRN_PATTERN, "[MASKED_RRN]");
}
