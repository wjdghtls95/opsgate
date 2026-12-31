import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnalysisReport } from "@opsgate/shared";
import { JiraTrackerAdapter } from "../../../../src/integrations/jira/jira-tracker.adapter.js";
import { MockDocsAdapter } from "../../../../src/integrations/mock/mock.adapters.js";
import { NotionDocsAdapter } from "../../../../src/integrations/notion/notion-docs.adapter.js";
import { PublisherService } from "../../../../src/modules/agents/publisher.service.js";
import { createInMemoryDatabase } from "../../../helpers/test-database.factory.js";

function buildTwoItemReport(): AnalysisReport {
  return {
    background: "서버 장애 원인 분석 요약",
    decisions: ["장애 대응 티켓 2건 발행"],
    risks: ["지연 증가 위험"],
    actionItems: [
      { title: "서버 장애 — 요구사항 확인 및 실행", description: "1차 복구", priority: "High", ownerRole: "백엔드" },
      { title: "서버 장애 — 재현 테스트(TDD) 및 사후 히스토리 기록", description: "2차 재발 방지", priority: "High", ownerRole: "개발" },
    ],
    estimate: {
      feasible: "yes",
      effortHoursMin: 2,
      effortHoursMax: 4,
      monthlyCostKrwMin: 0,
      monthlyCostKrwMax: 10000,
      assumptions: [],
      matchedRuleIds: [],
    },
    relatedHistoryIds: [],
    visual: { kind: "none", title: "없음", reason: "테스트" },
    maskedInputPreview: "서버 장애 확인",
  };
}

describe("PublisherService (per-ticket Jira checkpoint & per-project targets)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("persists each Jira ticket as created using real JiraTrackerAdapter so mid-batch 503 retry creates only remaining tickets (total 2, zero duplicates)", async () => {
    const db = createInMemoryDatabase();

    try {
      const createdJiraPayloads: Array<{ fields: { project: { key: string }; summary: string } }> = [];
      let jiraAttempt = 0;

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        jiraAttempt += 1;
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { fields: { project: { key: string }; summary: string } };

        if (jiraAttempt === 1) {
          createdJiraPayloads.push(parsed);
          return new Response(JSON.stringify({ id: "10001", key: "OPS-1" }), { status: 201 });
        }

        if (jiraAttempt === 2) {
          return new Response("Service Unavailable", { status: 503 });
        }

        createdJiraPayloads.push(parsed);
        return new Response(JSON.stringify({ id: "10002", key: "OPS-2" }), { status: 201 });
      });

      const docs = new MockDocsAdapter();
      const jira = new JiraTrackerAdapter("https://example.atlassian.net", "ops@example.com", "token-test", "OPS");
      const publisher = new PublisherService(db.runs, db.projects, db.outbox, docs, jira);

      const report = buildTwoItemReport();
      const run = db.runs.create({
        projectId: "proj_default",
        source: "admin",
        channelId: "admin-console",
        threadId: "thread-1",
        title: "서버 장애",
        payloadHash: "hash-server-outage",
        status: "approved",
      });
      db.runs.update(run.id, { analysis: report });

      // First publish: Notion succeeds, Jira #1 (OPS-1) succeeds, Jira #2 throws 503
      await expect(publisher.publish(db.runs.findById(run.id)!, report)).rejects.toThrow(/Jira API 503/);

      const afterFirstFail = db.runs.findById(run.id)!;
      expect(afterFirstFail.published?.notionUrl).toContain("https://notion.so/mock/");
      expect(afterFirstFail.published?.jiraKeys).toEqual(["OPS-1"]);
      expect(docs.pages).toHaveLength(1);

      // Retry publish: skips Notion AND skips item #1 -> creates ONLY item #2 (OPS-2)
      const finalLinks = await publisher.publish(afterFirstFail, report);

      expect(finalLinks.jiraKeys).toEqual(["OPS-1", "OPS-2"]);
      expect(finalLinks.jiraUrls).toEqual([
        "https://example.atlassian.net/browse/OPS-1",
        "https://example.atlassian.net/browse/OPS-2",
      ]);
      expect(docs.pages).toHaveLength(1);
      expect(jiraAttempt).toBe(3); // 1st OK + 2nd 503 + 3rd retry OK
      expect(createdJiraPayloads).toHaveLength(2); // Exactly 2 tickets created total, zero orphans!
      expect(createdJiraPayloads[0].fields.summary).toContain("요구사항 확인");
      expect(createdJiraPayloads[1].fields.summary).toContain("재현 테스트");

      const finalRun = db.runs.findById(run.id)!;
      expect(finalRun.status).toBe("published");
      expect(finalRun.published?.jiraKeys).toEqual(["OPS-1", "OPS-2"]);
    } finally {
      db.close();
    }
  });

  it("routes Notion databaseId, Jira projectKey, and Discord channelId per project with fallback to global defaults", async () => {
    const db = createInMemoryDatabase();

    try {
      const capturedNotionDbs: string[] = [];
      const capturedJiraKeys: string[] = [];

      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
        const urlStr = String(url);
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;

        if (urlStr.includes("api.notion.com")) {
          const parent = body.parent as { database_id: string };
          capturedNotionDbs.push(parent.database_id);
          return new Response(
            JSON.stringify({ id: "page-1", url: `https://notion.so/${parent.database_id}/page-1` }),
            { status: 200 },
          );
        }

        const fields = body.fields as { project: { key: string } };
        capturedJiraKeys.push(fields.project.key);
        return new Response(JSON.stringify({ id: "20001", key: `${fields.project.key}-1` }), { status: 201 });
      });

      const notion = new NotionDocsAdapter("ntn-test-key", "global-notion-db");
      const jira = new JiraTrackerAdapter("https://example.atlassian.net", "ops@example.com", "token-test", "GLOBAL");
      const publisher = new PublisherService(db.runs, db.projects, db.outbox, notion, jira);

      const customProject = db.projects.create({
        slug: "payments",
        name: "결제 서비스",
        description: "결제 전용",
        discordChannelId: "999888777666",
        notionDatabaseId: "project-payments-db",
        jiraProjectKey: "PAY",
      });

      const singleItemReport: AnalysisReport = {
        ...buildTwoItemReport(),
        actionItems: [buildTwoItemReport().actionItems[0]],
      };

      // 1. Custom project -> uses per-project Notion DB, Jira key, and Discord channel
      const payRun = db.runs.create({
        projectId: customProject.id,
        source: "admin",
        channelId: "admin-console",
        threadId: "thread-admin-1",
        title: "결제 프로젝트 발행 테스트",
        payloadHash: "hash-pay-1",
        status: "approved",
      });
      await publisher.publish(payRun, singleItemReport);

      // 2. Default project (no overrides) -> falls back to global .env defaults
      const defaultRun = db.runs.create({
        projectId: "proj_default",
        source: "admin",
        channelId: "admin-console",
        threadId: "thread-admin-2",
        title: "기본 프로젝트 폴백 테스트",
        payloadHash: "hash-def-1",
        status: "approved",
      });
      await publisher.publish(defaultRun, singleItemReport);

      expect(capturedNotionDbs).toEqual(["project-payments-db", "global-notion-db"]);
      expect(capturedJiraKeys).toEqual(["PAY", "GLOBAL"]);

      const payOutbox = db.outbox.list(customProject.id);
      expect(payOutbox).toHaveLength(1);
      const payMsgPayload = JSON.parse(payOutbox[0].payloadJson) as { channelId: string; threadId?: string };
      expect(payMsgPayload.channelId).toBe("999888777666");
      expect(payMsgPayload.threadId).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
