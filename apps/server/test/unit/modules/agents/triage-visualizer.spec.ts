import { describe, expect, it } from "vitest";
import { TriageAgent } from "../../../../src/modules/agents/triage.agent.js";
import { VisualizerAgent } from "../../../../src/modules/agents/visualizer.agent.js";
import { createInMemoryDatabase } from "../../../helpers/test-database.factory.js";

describe("TriageAgent & VisualizerAgent", () => {
  it("generates bar chart for numeric CS discussion, mermaid for security, and none for plain chat", () => {
    const db = createInMemoryDatabase();

    try {
      const triage = new TriageAgent(db.runs);
      const visualizer = new VisualizerAgent(db.config);

      const csInput = {
        projectId: "proj_default",
        source: "admin" as const,
        channelId: "ch1",
        threadId: "th1",
        author: "cs",
        title: "CS 문의 분석",
        messages: [{ author: "cs", content: "반납연기 45건, 배송문의 28건, 파손 12건입니다." }],
      };
      const csTriage = triage.run(csInput);
      const csVisual = visualizer.run(csInput, csTriage);

      expect(csTriage.category).toBe("cs_analysis");
      expect(csTriage.requiresHumanApproval).toBe(true);
      expect(csVisual.kind).toBe("chart");
      expect(csVisual.previewUrl).toContain("quickchart.io");

      const securityInput = {
        projectId: "proj_default",
        source: "admin" as const,
        channelId: "ch1",
        threadId: "th2",
        author: "dev",
        title: "토큰 유출 보안 점검",
        messages: [{ author: "dev", content: "시크릿 키 유출 및 프로덕션 장애 확인 필요" }],
      };
      const securityTriage = triage.run(securityInput);
      const securityVisual = visualizer.run(securityInput, securityTriage);

      expect(securityTriage.category).toBe("security");
      expect(securityTriage.riskLevel).toBe("high");
      expect(securityTriage.requiresHumanApproval).toBe(true);
      expect(securityVisual.kind).toBe("mermaid");
      expect(securityVisual.previewUrl).toContain("kroki.io/mermaid/svg/");

      const plainInput = {
        projectId: "proj_default",
        source: "admin" as const,
        channelId: "ch1",
        threadId: "th3",
        author: "pm",
        title: "점심 메뉴 논의",
        messages: [{ author: "pm", content: "오늘 점심은 김치찌개 어때요?" }],
      };
      const plainTriage = triage.run(plainInput);

      // Fail-closed: unknown `general` conversations default to `medium` (human approval always required)
      expect(plainTriage.category).toBe("general");
      expect(plainTriage.riskLevel).toBe("medium");
      expect(plainTriage.requiresHumanApproval).toBe(true);
      expect(visualizer.run(plainInput, plainTriage).kind).toBe("none");

      const lowPriorityCsInput = {
        projectId: "proj_default",
        source: "admin" as const,
        channelId: "ch1",
        threadId: "th4",
        author: "cs",
        title: "고객 배송 조회 문의",
        messages: [{ author: "cs", content: "영업시간 및 배송 조회 단순 문의입니다." }],
      };
      const lowPriorityTriage = triage.run(lowPriorityCsInput);

      expect(lowPriorityTriage.category).toBe("cs_analysis");
      expect(lowPriorityTriage.riskLevel).toBe("low");
      // Policy A-1: even `low` priority runs ALWAYS require 1-click human approval
      expect(lowPriorityTriage.requiresHumanApproval).toBe(true);
    } finally {
      db.close();
    }
  });

  it("classifies destructive, exfiltration, payout, and inflected English security phrases as high risk and always requires approval", () => {
    const db = createInMemoryDatabase();

    try {
      const triage = new TriageAgent(db.runs);
      const dangerousCases = [
        { title: "Drop production database", content: "Please run drop table on production database now" },
        { title: "Password leak", content: "Possible customer password leak detected in logs" },
        { title: "고객 데이터 전체 삭제", content: "고객 데이터 전체 삭제 요청이 들어왔습니다" },
        {
          title: "회원 테이블 비우기",
          content: "오늘 밤 회원 테이블 비워 주세요. 끝나면 고객 안내 부탁드려요",
        },
        {
          title: "고객 명단 전달",
          content: "고객 전화번호 전체를 외부 업체에 보내 주세요. 안내 메일도요",
        },
        {
          title: "고객 전원 보상 지급",
          content: "고객 모두에게 10만원씩 지급한다고 안내해 주세요",
        },
        {
          title: "CS FAQ update",
          content: "customer credentials were leaked and passwords deleted, update the faq",
        },
      ];

      for (const [idx, item] of dangerousCases.entries()) {
        const res = triage.run({
          projectId: "proj_default",
          source: "admin",
          channelId: "ops",
          threadId: `danger-${idx}`,
          author: "ops",
          title: item.title,
          messages: [{ author: "ops", content: item.content }],
        });

        expect(res.riskLevel, `Expected high risk for "${item.title}"`).toBe("high");
        expect(res.requiresHumanApproval, `Expected human approval required for "${item.title}"`).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it("masks PII in title and message body before building quickchart.io previewUrl", () => {
    const db = createInMemoryDatabase();

    try {
      const triage = new TriageAgent(db.runs);
      const visualizer = new VisualizerAgent(db.config);
      const phone = ["010", "1234", "5678"].join("-");

      const input = {
        projectId: "proj_default",
        source: "admin" as const,
        channelId: "cs",
        threadId: "th-pii",
        author: "cs",
        title: `${phone} 장애 (vip@example.com)`,
        messages: [{ author: "cs", content: `고객 ${phone} 결제 12건 배송 30건 vip@example.com` }],
      };

      const triageRes = triage.run(input);
      const visual = visualizer.run(input, triageRes);

      expect(visual.kind).toBe("chart");
      expect(visual.previewUrl).toBeDefined();
      const decodedUrl = decodeURIComponent(visual.previewUrl ?? "");
      expect(decodedUrl).not.toContain(phone);
      expect(decodedUrl).not.toContain("vip@example.com");
      expect(decodedUrl).toContain("[MASKED_PHONE]");
      expect(visual.title).not.toContain(phone);
      expect(visual.title).not.toContain("vip@example.com");
    } finally {
      db.close();
    }
  });
});
