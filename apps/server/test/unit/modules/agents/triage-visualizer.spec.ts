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
      const csTriage = triage.run(csInput, false);
      const csVisual = visualizer.run(csInput, csTriage);

      expect(csTriage.category).toBe("cs_analysis");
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
      const securityTriage = triage.run(securityInput, true);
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
      const plainTriage = triage.run(plainInput, true);

      expect(plainTriage.category).toBe("general");
      expect(plainTriage.requiresHumanApproval).toBe(false);
      expect(visualizer.run(plainInput, plainTriage).kind).toBe("none");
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

      const triageRes = triage.run(input, false);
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
