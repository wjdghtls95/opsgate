import { Inject, Injectable } from "@nestjs/common";
import type { EventCategory, IncomingThreadInput, RiskLevel, TriageResult } from "@opsgate/shared";
import { sha256Hex } from "../../common/utils/crypto.util.js";
import { RunsRepository } from "../../database/repositories/runs.repository.js";

const HIGH_RISK_KEYWORDS = [
  "가격",
  "요금",
  "결제",
  "환불",
  "과금",
  "예산",
  "보안",
  "취약점",
  "유출",
  "권한",
  "인증",
  "배포",
  "프로덕션",
  "운영 DB",
  "스키마",
  "장애",
  "롤백",
];

const SECURITY_KEYWORDS = ["보안", "취약점", "유출", "시크릿", "토큰", "XSS", "SQL", "CSRF", "CVE"];
const INCIDENT_KEYWORDS = ["장애", "에러", "502", "500", "버그", "터졌", "안됨", "오류", "실패", "타임아웃"];
const CS_KEYWORDS = ["CS", "문의", "고객", "반납", "배송", "취소", "환불", "카톡", "상담", "불만"];
const FEATURE_KEYWORDS = ["추가", "연동", "자동화", "기능", "가능", "만들", "도입", "개발", "개선"];

@Injectable()
export class TriageAgent {
  constructor(@Inject(RunsRepository) private readonly runs: RunsRepository) {}

  run(input: IncomingThreadInput, autoApproveLowRisk: boolean): TriageResult {
    const fullText = `${input.title} ${input.messages.map((message) => message.content).join(" ")}`;
    const lowerText = fullText.toLowerCase();

    const category = this.classifyCategory(lowerText);
    const matchedHighRisk = HIGH_RISK_KEYWORDS.filter((keyword) => lowerText.includes(keyword.toLowerCase()));
    const riskLevel = this.assessRiskLevel(category, matchedHighRisk.length);
    const approvalReasons = this.buildApprovalReasons(category, matchedHighRisk, autoApproveLowRisk);

    const requiresHumanApproval = riskLevel !== "low" || !autoApproveLowRisk;
    const dedupeKey = this.computeDedupeKey(input);
    const existing = this.runs.findRecentByDedupeKey(input.projectId, dedupeKey);

    return {
      category,
      riskLevel,
      requiresHumanApproval,
      approvalReasons,
      dedupeKey,
      isDuplicate: Boolean(existing),
      summaryLine: `[${category}] 위험도 ${riskLevel.toUpperCase()} — ${input.title}`,
    };
  }

  private classifyCategory(lowerText: string): EventCategory {
    const hasAny = (keywords: string[]) => keywords.some((keyword) => lowerText.includes(keyword.toLowerCase()));

    if (hasAny(SECURITY_KEYWORDS)) {
      return "security";
    }

    if (hasAny(INCIDENT_KEYWORDS)) {
      return "incident";
    }

    if (hasAny(CS_KEYWORDS)) {
      return "cs_analysis";
    }

    if (hasAny(FEATURE_KEYWORDS)) {
      return "feature_request";
    }

    return "general";
  }

  private assessRiskLevel(category: EventCategory, highRiskKeywordCount: number): RiskLevel {
    if (category === "security" || highRiskKeywordCount >= 2) {
      return "high";
    }

    if (category === "incident" || category === "feature_request" || highRiskKeywordCount === 1) {
      return "medium";
    }

    return "low";
  }

  private buildApprovalReasons(
    category: EventCategory,
    matchedHighRisk: string[],
    autoApproveLowRisk: boolean,
  ): string[] {
    const reasons: string[] = [];

    if (category === "security") {
      reasons.push("보안·권한 관련 이슈");
    }

    if (matchedHighRisk.length > 0) {
      reasons.push(`민감 키워드 감지: ${matchedHighRisk.slice(0, 4).join(", ")}`);
    }

    if (!autoApproveLowRisk && reasons.length === 0) {
      reasons.push("기본 정책: Notion·Jira 외부 등록 전 1클릭 사람 확인");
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
