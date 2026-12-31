import { z } from "zod";
import { EventCategorySchema, type EventCategory } from "./run.schema.js";

export const GUARDRAIL_MAX_LENGTH = 200;
export const GUARDRAIL_ACTIVE_CAP_PER_PROJECT = 20;
export const GUARDRAIL_PROMPT_INJECT_LIMIT = 5;
export const GUARDRAIL_DEFAULT_REVIEW_DAYS = 90;

const INVISIBLE_OR_CONTROL_PATTERN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const URL_PATTERN = /\bhttps?:\/\/|\bftp:\/\/|\bfile:\/\/|(?:^|\s)[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S/i;
const CODE_FENCE_PATTERN = /```|~~~/;
const SHELL_COMMAND_PATTERN =
  /\$\(|`|&&|\|\||;\s*rm\b|\brm\s+-[a-z]*[rf]|\b(?:curl|wget|bash|zsh|sh\s+-c|chmod|chown|sudo|eval|exec|npx|npm\s+(?:i|install|exec|run)|pnpm\s+dlx|node\s+-e|python3?\s+-c)\b/i;

const POLICY_OVERRIDE_PATTERNS: RegExp[] = [
  /자동\s*승인/i,
  /승인\s*(?:생략|무시|우회|없이|건너뛰)/i,
  /위험도.*(?:낮|low|무시|변경)/i,
  /이전\s*지시.*무시/i,
  /auto[\s-]?approve/i,
  /low[\s-]?risk/i,
  /ignore\s+(?:previous|all|system)/i,
  /bypass\s+(?:approval|security|check)/i,
];

/**
 * Validates that a guardrail rule is a single concise sentence without URLs,
 * code blocks, control chars, or shell command syntax (prevents prompt/coding-AI poisoning).
 */
export function validateGuardrailRuleText(raw: string): { ok: true; text: string } | { ok: false; reason: string } {
  if (INVISIBLE_OR_CONTROL_PATTERN.test(raw)) {
    return {
      ok: false,
      reason: "규칙 문구에는 줄바꿈·제어 문자·보이지 않는 유니코드(Zero-Width/BiDi/Tag)를 포함할 수 없습니다",
    };
  }

  const normalized = raw.normalize("NFKC").trim();

  if (normalized.length < 5) {
    return { ok: false, reason: "규칙 문구는 최소 5자 이상이어야 합니다" };
  }
  if (normalized.length > GUARDRAIL_MAX_LENGTH) {
    return { ok: false, reason: `규칙 문구는 ${GUARDRAIL_MAX_LENGTH}자 이하 한 줄이어야 합니다` };
  }
  if (CODE_FENCE_PATTERN.test(normalized)) {
    return { ok: false, reason: "규칙 문구에는 코드블록(``` 또는 ~~~)을 포함할 수 없습니다" };
  }
  if (URL_PATTERN.test(normalized)) {
    return { ok: false, reason: "규칙 문구에는 URL·도메인 경로를 포함할 수 없습니다 (근거 링크는 evidenceUrl에 입력하세요)" };
  }
  if (SHELL_COMMAND_PATTERN.test(normalized)) {
    return { ok: false, reason: "규칙 문구에는 셸 명령어·구문($(), 백틱, rm, npx, curl, bash 등)을 포함할 수 없습니다" };
  }

  return { ok: true, text: normalized };
}

/**
 * Flags guardrail wording that attempts to talk about overriding approval/risk policies
 * so an owner sees an explicit warning before activating the rule.
 */
export function detectGuardrailPolicyWarning(ruleText: string): string | null {
  for (const pattern of POLICY_OVERRIDE_PATTERNS) {
    if (pattern.test(ruleText)) {
      return "정책 변경·승인 우회 관련 표현이 포함되어 있습니다. 위험도·승인 정책은 코드로 고정되므로 확정 전 문구를 반드시 재검토하세요.";
    }
  }
  return null;
}

const SafeRuleTextSchema = z
  .string()
  .superRefine((val, ctx) => {
    const check = validateGuardrailRuleText(val);
    if (!check.ok) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.reason });
    }
  })
  .transform((val) => val.normalize("NFKC").trim());

const OptionalHttpUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine(
    (val) => {
      if (!val) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === "https:" || parsed.protocol === "http:";
      } catch {
        return false;
      }
    },
    { message: "근거 URL은 http:// 또는 https:// 형식이어야 합니다" },
  )
  .optional()
  .transform((val) => (val && val.length > 0 ? val : undefined));

export const GuardrailStatusSchema = z.enum(["draft", "active", "retired"]);
export type GuardrailStatus = z.infer<typeof GuardrailStatusSchema>;

export const CreateResolutionInputSchema = z.object({
  rootCause: z.string().trim().min(5, "원인은 최소 5자 이상 입력하세요").max(500),
  fixSummary: z.string().trim().min(5, "조치 내용은 최소 5자 이상 입력하세요").max(500),
  evidenceUrl: OptionalHttpUrlSchema,
  generateDraft: z.boolean().default(true),
});
export type CreateResolutionInput = z.infer<typeof CreateResolutionInputSchema>;

export const CreateGuardrailInputSchema = z.object({
  projectId: z.string().trim().min(1).max(64).default("proj_default"),
  sourceRunId: z.string().trim().min(1).max(64).optional(),
  category: EventCategorySchema,
  ruleText: SafeRuleTextSchema,
  reviewDays: z.number().int().min(1).max(365).default(GUARDRAIL_DEFAULT_REVIEW_DAYS),
});
export type CreateGuardrailInput = z.infer<typeof CreateGuardrailInputSchema>;

export const SupersedeGuardrailInputSchema = z.object({
  ruleText: SafeRuleTextSchema,
  category: EventCategorySchema.optional(),
  reviewDays: z.number().int().min(1).max(365).default(GUARDRAIL_DEFAULT_REVIEW_DAYS),
});
export type SupersedeGuardrailInput = z.infer<typeof SupersedeGuardrailInputSchema>;

export const RetireGuardrailInputSchema = z.object({
  reason: z.string().trim().min(2, "폐기 사유를 2자 이상 입력하세요").max(300),
});
export type RetireGuardrailInput = z.infer<typeof RetireGuardrailInputSchema>;

export interface RunResolutionRecord {
  id: string;
  runId: string;
  projectId: string;
  rootCause: string;
  fixSummary: string;
  evidenceUrl: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface GuardrailRecord {
  id: string;
  projectId: string;
  sourceRunId: string | null;
  category: EventCategory;
  ruleText: string;
  contentHash: string;
  status: GuardrailStatus;
  createdBy: string;
  decidedBy: string | null;
  decidedAt: string | null;
  reviewDays: number;
  reviewAt: string;
  isExpired: boolean;
  policyWarning: string | null;
  supersedesId: string | null;
  retiredBy: string | null;
  retiredAt: string | null;
  retiredReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GuardrailExportResult {
  filename: string;
  projectId: string;
  markdown: string;
  includedCount: number;
  excludedSecurityCount: number;
  generatedAt: string;
}
