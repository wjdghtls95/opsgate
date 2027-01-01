import { describe, expect, it, vi } from "vitest";
import type { IncomingThreadInput, TriageResult, VisualArtifact } from "@opsgate/shared";
import { loadConfig } from "../../../../src/config/config.loader.js";
import type { PricingRulesRepository } from "../../../../src/database/repositories/pricing-rules.repository.js";
import type { RunsRepository } from "../../../../src/database/repositories/runs.repository.js";
import type { LlmProvider } from "../../../../src/integrations/integrations.types.js";
import { AnalystAgent } from "../../../../src/modules/agents/analyst.agent.js";

describe("AnalystAgent & Config defaults", () => {
  it("masks PII in BOTH thread title and messages before sending prompt to LLM and in fallback output", async () => {
    const completeJson = vi.fn(async <T>(_system: string, _user: string, fallback: () => T) => fallback());
    const llm: LlmProvider = {
      name: "stub-live-llm",
      isLive: true,
      completeJson,
    };

    const pricingRules = {
      list: vi.fn(() => []),
    } as unknown as PricingRulesRepository;

    const runs = {
      searchHistory: vi.fn(() => []),
    } as unknown as RunsRepository;

    const agent = new AnalystAgent(pricingRules, runs, llm);

    const titlePhone = ["010", "9988", "7766"].join("-");
    const bodyPhone = ["010", "1234", "5678"].join("-");

    const input: IncomingThreadInput = {
      projectId: "proj_default",
      source: "admin",
      channelId: "cs",
      threadId: "t-1",
      author: "operator",
      title: `고객 ${titlePhone} (vip@example.com) 환불 장애 문의`,
      messages: [{ author: "cs", content: `연락처 ${bodyPhone} / test@example.com 확인 요청` }],
    };

    const triage: TriageResult = {
      category: "cs_analysis",
      riskLevel: "medium",
      requiresHumanApproval: true,
      approvalReasons: ["외부 발행 전 검토"],
      dedupeKey: "dedupe-1",
      isDuplicate: false,
      summaryLine: "summary",
    };

    const visual: VisualArtifact = { kind: "none", title: "없음", reason: "테스트" };

    const report = await agent.run(input, triage, visual);

    expect(completeJson).toHaveBeenCalledTimes(1);
    const sentUserPrompt = completeJson.mock.calls[0]?.[1] as string;

    expect(sentUserPrompt).not.toContain(titlePhone);
    expect(sentUserPrompt).not.toContain("vip@example.com");
    expect(sentUserPrompt).not.toContain(bodyPhone);
    expect(sentUserPrompt).not.toContain("test@example.com");
    expect(sentUserPrompt).toContain("[MASKED_PHONE]");
    expect(sentUserPrompt).toContain("[MASKED_EMAIL]");

    expect(report.decisions.join(" ")).not.toContain(titlePhone);
    expect(report.decisions.join(" ")).not.toContain("vip@example.com");
    expect(report.actionItems[0]?.title).not.toContain(titlePhone);
  });

  it("uses an active Anthropic Sonnet default model instead of retired claude-sonnet-4-20250514", () => {
    const config = loadConfig({ NODE_ENV: "test" });
    expect(config.anthropicModel).toBe("claude-sonnet-5-6");
    expect(config.anthropicModel).not.toBe("claude-sonnet-4-20250514");
  });

  it("enforces Secure cookies by default in production and honors explicit OPSGATE_COOKIE_SECURE overrides", () => {
    expect(loadConfig({ NODE_ENV: "production" }).cookieSecure).toBe(true);
    expect(loadConfig({ NODE_ENV: "development" }).cookieSecure).toBe(false);
    expect(loadConfig({ NODE_ENV: "test" }).cookieSecure).toBe(false);
    expect(loadConfig({ NODE_ENV: "production", OPSGATE_COOKIE_SECURE: "false" }).cookieSecure).toBe(false);
    expect(loadConfig({ NODE_ENV: "development", OPSGATE_COOKIE_SECURE: "true" }).cookieSecure).toBe(true);
  });
});
