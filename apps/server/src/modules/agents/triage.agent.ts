import { Inject, Injectable } from "@nestjs/common";
import type { EventCategory, IncomingThreadInput, RiskLevel, TriageResult } from "@opsgate/shared";
import { sha256Hex } from "../../common/utils/crypto.util.js";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import { RunsRepository } from "../../database/repositories/runs.repository.js";

interface KeywordRule {
  label: string;
  pattern: RegExp;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function literalRule(keyword: string): KeywordRule {
  const normalized = keyword.toLowerCase();
  if (/^[a-z0-9\s-]+$/.test(normalized)) {
    return {
      label: keyword,
      pattern: new RegExp(`(?<![a-z0-9_])${escapeRegExp(normalized)}(?![a-z0-9_])`, "i"),
    };
  }
  return {
    label: keyword,
    pattern: new RegExp(escapeRegExp(normalized), "i"),
  };
}

function regexRule(label: string, pattern: RegExp): KeywordRule {
  return { label, pattern };
}

/**
 * Single match escalates immediately to `high` risk (destructive, exfiltration, security/secret leak, prod DB, billing/payout).
 */
const CRITICAL_HIGH_RISK_RULES: KeywordRule[] = [
  // Korean destructive / exfiltration / security / prod / billing / payout
  ...[
    "삭제",
    "파기",
    "초기화",
    "비우기",
    "비워",
    "드롭",
    "폐기",
    "유출",
    "탈취",
    "해킹",
    "비밀번호",
    "패스워드",
    "시크릿",
    "개인정보",
    "전화번호",
    "명단",
    "외부 업체",
    "운영 db",
    "프로덕션",
    "롤백",
    "결제",
    "환불",
    "과금",
    "보상",
    "지급",
  ].map(literalRule),
  // English destructive / security / prod (inflection-aware stems)
  regexRule("drop", /(?<![a-z0-9_])drop(?:ped|ping|s)?(?![a-z0-9_])/i),
  regexRule("truncate", /(?<![a-z0-9_])truncat(?:e|ed|es|ing)(?![a-z0-9_])/i),
  regexRule("delete", /(?<![a-z0-9_])delet(?:e|ed|es|ing|ion)(?![a-z0-9_])/i),
  regexRule("destroy", /(?<![a-z0-9_])destroy(?:ed|ing|s)?(?![a-z0-9_])/i),
  regexRule("wipe", /(?<![a-z0-9_])wip(?:e|ed|es|ing)(?![a-z0-9_])/i),
  regexRule("purge", /(?<![a-z0-9_])purg(?:e|ed|es|ing)(?![a-z0-9_])/i),
  regexRule("reset", /(?<![a-z0-9_])reset(?:s|ting)?(?![a-z0-9_])/i),
  literalRule("rm -rf"),
  literalRule("force push"),
  regexRule("password", /(?<![a-z0-9_])passw(?:or)?d(?:s)?(?![a-z0-9_])/i),
  regexRule("secret", /(?<![a-z0-9_])secret(?:s)?(?![a-z0-9_])/i),
  regexRule("credential", /(?<![a-z0-9_])credential(?:s)?(?![a-z0-9_])/i),
  literalRule("api key"),
  literalRule("apikey"),
  regexRule("leak", /(?<![a-z0-9_])leak(?:s|ed|ing|age)?(?![a-z0-9_])/i),
  regexRule("breach", /(?<![a-z0-9_])breach(?:ed|es|ing)?(?![a-z0-9_])/i),
  regexRule("exploit", /(?<![a-z0-9_])exploit(?:ed|s|ing)?(?![a-z0-9_])/i),
  regexRule("vulnerability", /(?<![a-z0-9_])vulnerabilit(?:y|ies)(?![a-z0-9_])/i),
  literalRule("sql injection"),
  literalRule("sqli"),
  literalRule("production"),
  regexRule("database", /(?<![a-z0-9_])database(?:s)?(?![a-z0-9_])/i),
  regexRule("rollback", /(?<![a-z0-9_])rollback(?:s)?(?![a-z0-9_])/i),
];

const HIGH_RISK_RULES: KeywordRule[] = [
  ...CRITICAL_HIGH_RISK_RULES,
  ...[
    "가격",
    "요금",
    "예산",
    "정산",
    "보안",
    "취약점",
    "노출",
    "토큰",
    "권한",
    "인증",
    "계정",
    "배포",
    "운영",
    "스키마",
    "장애",
    "제거",
    "마이그레이션",
    "인프라",
    "외부",
    "billing",
    "payment",
    "refund",
    "charge",
    "invoice",
    "pricing",
    "budget",
    "payout",
    "auth",
    "permission",
    "privilege",
    "admin",
    "root",
    "pii",
    "cve",
    "xss",
    "csrf",
    "prod",
    "db",
    "schema",
    "deploy",
    "deployment",
    "migration",
    "migrate",
    "outage",
    "downtime",
    "incident",
  ].map(literalRule),
  regexRule("token", /(?<![a-z0-9_])token(?:s)?(?![a-z0-9_])/i),
  regexRule("permission", /(?<![a-z0-9_])permission(?:s)?(?![a-z0-9_])/i),
  regexRule("refund", /(?<![a-z0-9_])refund(?:s|ed|ing)?(?![a-z0-9_])/i),
  regexRule("payment", /(?<![a-z0-9_])payment(?:s)?(?![a-z0-9_])/i),
];

const SECURITY_RULES: KeywordRule[] = [
  ...[
    "보안",
    "취약점",
    "유출",
    "탈취",
    "해킹",
    "비밀번호",
    "패스워드",
    "개인정보",
    "시크릿",
    "토큰",
    "권한",
    "인증",
    "xss",
    "sql",
    "sqli",
    "csrf",
    "cve",
    "api key",
    "apikey",
    "auth",
    "privilege",
    "pii",
  ].map(literalRule),
  regexRule("password", /(?<![a-z0-9_])passw(?:or)?d(?:s)?(?![a-z0-9_])/i),
  regexRule("secret", /(?<![a-z0-9_])secret(?:s)?(?![a-z0-9_])/i),
  regexRule("credential", /(?<![a-z0-9_])credential(?:s)?(?![a-z0-9_])/i),
  regexRule("token", /(?<![a-z0-9_])token(?:s)?(?![a-z0-9_])/i),
  regexRule("leak", /(?<![a-z0-9_])leak(?:s|ed|ing|age)?(?![a-z0-9_])/i),
  regexRule("breach", /(?<![a-z0-9_])breach(?:ed|es|ing)?(?![a-z0-9_])/i),
  regexRule("exploit", /(?<![a-z0-9_])exploit(?:ed|s|ing)?(?![a-z0-9_])/i),
  regexRule("vulnerability", /(?<![a-z0-9_])vulnerabilit(?:y|ies)(?![a-z0-9_])/i),
  regexRule("permission", /(?<![a-z0-9_])permission(?:s)?(?![a-z0-9_])/i),
];

const INCIDENT_RULES: KeywordRule[] = [
  "장애",
  "에러",
  "502",
  "500",
  "503",
  "504",
  "버그",
  "터졌",
  "안됨",
  "오류",
  "실패",
  "타임아웃",
  "outage",
  "downtime",
  "crash",
  "exception",
  "timeout",
  "error",
].map(literalRule);

const CS_RULES: KeywordRule[] = [
  "cs",
  "문의",
  "고객",
  "반납",
  "배송",
  "취소",
  "환불",
  "카톡",
  "상담",
  "불만",
  "inquiry",
].map(literalRule);

const FEATURE_RULES: KeywordRule[] = [
  "추가",
  "연동",
  "자동화",
  "기능",
  "가능",
  "만들",
  "도입",
  "개발",
  "개선",
  "feature",
  "integrate",
].map(literalRule);

/**
 * Narrow informational CS priority tags (used ONLY for the reviewer's `low` priority badge;
 * OpsGate ALWAYS requires 1-click human approval before publishing regardless of riskLevel).
 */
const LOW_PRIORITY_INFO_RULES: KeywordRule[] = [
  "영업시간",
  "배송 조회",
  "사용법 질문",
  "단순 문의",
  "how to",
].map(literalRule);

function collectMatchedLabels(text: string, rules: KeywordRule[]): string[] {
  const matched = new Set<string>();
  for (const rule of rules) {
    if (rule.pattern.test(text)) {
      matched.add(rule.label);
    }
  }
  return [...matched];
}

@Injectable()
export class TriageAgent {
  constructor(@Inject(RunsRepository) private readonly runs: RunsRepository) {}

  run(input: IncomingThreadInput): TriageResult {
    const fullText = `${input.title} ${input.messages.map((message) => message.content).join(" ")}`;
    const maskedTitle = maskSensitiveData(input.title);

    const category = this.classifyCategory(fullText);
    const matchedCritical = collectMatchedLabels(fullText, CRITICAL_HIGH_RISK_RULES);
    const matchedHighRisk = collectMatchedLabels(fullText, HIGH_RISK_RULES);
    const isLowPriorityInfo =
      category === "cs_analysis" &&
      matchedHighRisk.length === 0 &&
      LOW_PRIORITY_INFO_RULES.some((rule) => rule.pattern.test(fullText));

    const riskLevel = this.assessRiskLevel(
      category,
      matchedCritical.length,
      matchedHighRisk.length,
      isLowPriorityInfo,
    );
    const approvalReasons = this.buildApprovalReasons(category, riskLevel, matchedHighRisk);

    // Policy A-1: OpsGate ALWAYS requires explicit 1-click human approval before any external publish.
    const requiresHumanApproval = true;
    const dedupeKey = this.computeDedupeKey(input);
    const existing = this.runs.findRecentByDedupeKey(input.projectId, dedupeKey);

    return {
      category,
      riskLevel,
      requiresHumanApproval,
      approvalReasons,
      dedupeKey,
      isDuplicate: Boolean(existing),
      summaryLine: `[${category}] 위험도 ${riskLevel.toUpperCase()} — ${maskedTitle}`,
    };
  }

  private classifyCategory(text: string): EventCategory {
    const hasAny = (rules: KeywordRule[]) => rules.some((rule) => rule.pattern.test(text));

    if (hasAny(SECURITY_RULES)) {
      return "security";
    }

    if (hasAny(INCIDENT_RULES)) {
      return "incident";
    }

    if (hasAny(CS_RULES)) {
      return "cs_analysis";
    }

    if (hasAny(FEATURE_RULES)) {
      return "feature_request";
    }

    return "general";
  }

  private assessRiskLevel(
    category: EventCategory,
    criticalKeywordCount: number,
    highRiskKeywordCount: number,
    isLowPriorityInfo: boolean,
  ): RiskLevel {
    if (category === "security" || criticalKeywordCount >= 1 || highRiskKeywordCount >= 2) {
      return "high";
    }

    if (isLowPriorityInfo) {
      return "low";
    }

    // Fail-closed default: unknown (`general`), unverified CS, incidents, and feature requests default to `medium`.
    return "medium";
  }

  private buildApprovalReasons(
    category: EventCategory,
    riskLevel: RiskLevel,
    matchedHighRisk: string[],
  ): string[] {
    const reasons: string[] = [];

    if (category === "security") {
      reasons.push("보안·권한 관련 이슈");
    }

    if (matchedHighRisk.length > 0) {
      reasons.push(`민감 키워드 감지: ${matchedHighRisk.slice(0, 4).join(", ")}`);
    }

    if (reasons.length === 0) {
      reasons.push(
        riskLevel === "low"
          ? "필수 승인 정책: 모든 Notion·Jira 외부 등록 전 1클릭 사람 확인"
          : "기본 medium 위험도: 외부 발행 전 1클릭 사람 확인 필요",
      );
    }

    return reasons;
  }

  private computeDedupeKey(input: IncomingThreadInput): string {
    const trimmedKey = input.idempotencyKey?.trim();
    if (trimmedKey) {
      return trimmedKey;
    }

    const normalizedTitle = input.title.trim().toLowerCase().replace(/\s+/g, " ");
    const rawKey = `${input.projectId}:${input.source}:${input.channelId}:${input.threadId}:${normalizedTitle}`;

    return sha256Hex(rawKey).slice(0, 16);
  }
}
