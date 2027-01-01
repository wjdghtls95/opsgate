import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionItem, AnalysisReport, RunRecord } from "@opsgate/shared";
import { isUncertainPublishError } from "../../src/common/utils/publish-error.util.js";
import { computePublishHashV1 } from "../../src/common/utils/publish-hash.util.js";
import { ErrorLogsRepository } from "../../src/database/repositories/error-logs.repository.js";
import { RunsRepository } from "../../src/database/repositories/runs.repository.js";
import { AnthropicLlmProvider } from "../../src/integrations/anthropic/anthropic-llm.provider.js";
import type {
  CreatedDocPage,
  CreatedTicket,
  DocsAdapter,
  DocsTargetOptions,
  LlmProvider,
  TrackerAdapter,
  TrackerTargetOptions,
} from "../../src/integrations/integrations.types.js";
import { JiraTrackerAdapter } from "../../src/integrations/jira/jira-tracker.adapter.js";
import { NotionDocsAdapter } from "../../src/integrations/notion/notion-docs.adapter.js";
import { OpenAiCompatibleLlmProvider } from "../../src/integrations/openai/openai-compatible-llm.provider.js";
import { createTestApp, type TestAppContext } from "../helpers/test-app.factory.js";

describe("Safety Hardening Integration (#1/#B AI failure, #2 Title PII, #3/#C/#D Publish Safety, #4/#A Approval Gate)", () => {
  const contexts: TestAppContext[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (contexts.length > 0) {
      const ctx = contexts.pop();
      if (ctx) {
        await ctx.close();
      }
    }
  });

  it("#1 records LLM 401 failure in run metadata + error_logs + Discord warning and allows explicit human approval (Option 1-A)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "invalid x-api-key" } }), { status: 401 }),
    );

    const ctx = await createTestApp(
      {},
      { llm: new AnthropicLlmProvider("bad-key", "claude-sonnet-5-6") },
    );
    contexts.push(ctx);

    const ingested = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        title: "고객 배송 조회 단순 문의",
        messages: [{ author: "cs", content: "영업시간 및 배송 조회 단순 문의입니다." }],
      })
      .expect(201);

    const run = ingested.body.run as RunRecord;
    expect(run.status).toBe("awaiting_approval");
    expect(run.triage?.requiresHumanApproval).toBe(true);
    expect(run.analysis?.analysisSource).toBe("fallback_on_error");
    expect(run.analysis?.llmProvider).toBe("anthropic");
    expect(run.analysis?.llmFailureReason).toContain("401");

    const errorLogs = ctx.app.get(ErrorLogsRepository).list("proj_default");
    const llmError = errorLogs.find((entry) => entry.errorCode === "LLM_ANALYSIS_FAILED" && entry.runId === run.id);
    expect(llmError).toBeDefined();
    expect(llmError?.internalMessage).toContain("401");

    await request(ctx.app.getHttpServer()).post("/api/outbox/process").set("Cookie", ctx.ownerCookie).expect(201);
    const approvalMessage = ctx.messengerAdapter.sentMessages.find((msg) => msg.approvalButtons?.runId === run.id);
    expect(approvalMessage?.content).toContain("AI 분석 실패");
    expect(approvalMessage?.content).toContain("401");

    const approved = await request(ctx.app.getHttpServer())
      .post(`/api/runs/${run.id}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "approved", expectedHash: run.payloadHash })
      .expect(201);

    expect(approved.body.run.status).toBe("published");
  });

  it("#1/#B flags partial LLM validation failure (e.g. invalid Korean priority '높음') as fallback_on_error while preserving valid empty arrays", async () => {
    // 1. Partial invalid actionItems (priority: "높음") -> MUST become fallback_on_error + record error_logs
    const partialBadLlm: LlmProvider = {
      name: "partial-bad-llm",
      isLive: true,
      async completeJson<T>(_s: string, _u: string, _fb: () => T): Promise<T> {
        return {
          background: "실제 AI 배경 요약",
          decisions: ["실제 결정 1"],
          risks: ["실제 리스크 1"],
          actionItems: [
            { title: "긴급 대응", description: "원인 수정", priority: "높음", ownerRole: "백엔드" },
          ],
        } as unknown as T;
      },
      async completeJsonWithMeta<T>(s: string, u: string, fb: () => T) {
        return {
          data: await this.completeJson(s, u, fb),
          source: "llm" as const,
          provider: this.name,
        };
      },
    };

    const badCtx = await createTestApp({}, { llm: partialBadLlm });
    contexts.push(badCtx);

    const partialRes = await request(badCtx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", badCtx.ownerCookie)
      .send({
        title: "부분 스키마 오류 테스트",
        messages: [{ author: "ops", content: "서비스 점검 확인" }],
      })
      .expect(201);

    const partialRun = partialRes.body.run as RunRecord;
    expect(partialRun.analysis?.analysisSource).toBe("fallback_on_error");
    expect(partialRun.analysis?.llmFailureReason).toContain("actionItems dropped 1 invalid item");

    const badLogs = badCtx.app.get(ErrorLogsRepository).list("proj_default");
    expect(badLogs.some((e) => e.errorCode === "LLM_ANALYSIS_FAILED" && e.runId === partialRun.id)).toBe(true);

    // 2. Intentional valid empty arrays (`risks: []`, `actionItems: []`) -> MUST remain `llm` with 0 errors and empty arrays preserved
    const validEmptyLlm: LlmProvider = {
      name: "valid-empty-llm",
      isLive: true,
      async completeJson<T>(_s: string, _u: string, _fb: () => T): Promise<T> {
        return {
          background: "단순 공유 스레드입니다.",
          decisions: ["별도 티켓 생성 없이 기록만 유지"],
          risks: [],
          actionItems: [],
        } as unknown as T;
      },
      async completeJsonWithMeta<T>(s: string, u: string, fb: () => T) {
        return {
          data: await this.completeJson(s, u, fb),
          source: "llm" as const,
          provider: this.name,
        };
      },
    };

    const okCtx = await createTestApp({}, { llm: validEmptyLlm });
    contexts.push(okCtx);

    const emptyRes = await request(okCtx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", okCtx.ownerCookie)
      .send({
        title: "단순 공유 스레드",
        messages: [{ author: "ops", content: "회의 내용 공유합니다" }],
      })
      .expect(201);

    expect(emptyRes.body.run.analysis.analysisSource).toBe("llm");
    expect(emptyRes.body.run.analysis.risks).toEqual([]);
    expect(emptyRes.body.run.analysis.actionItems).toEqual([]);
    expect(okCtx.app.get(ErrorLogsRepository).list("proj_default")).toHaveLength(0);
  });

  it("#1 also surfaces HTTP failure metadata on OpenAiCompatibleLlmProvider", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("unauthorized", { status: 401 }));

    const ctx = await createTestApp(
      {},
      {
        llm: new OpenAiCompatibleLlmProvider({
          providerName: "openai",
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-4o-mini",
          apiKey: "bad-openai-key",
        }),
      },
    );
    contexts.push(ctx);

    const ingested = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        title: "OpenAI 실패 표시 검증",
        messages: [{ author: "ops", content: "서비스 점검 일정 확인" }],
      })
      .expect(201);

    expect(ingested.body.run.analysis.analysisSource).toBe("fallback_on_error");
    expect(ingested.body.run.analysis.llmProvider).toBe("openai");
    expect(ingested.body.run.analysis.llmFailureReason).toContain("401");
  });

  it("#2 masks PII in title across Discord (approval, held, rejected, published) and Notion while keeping hash & legacy awaiting_approval compatible", async () => {
    const capturedNotionBodies: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes("api.notion.com/v1/databases/")) {
        return new Response(JSON.stringify({ properties: { Name: { type: "title" } } }), { status: 200 });
      }
      if (urlStr.includes("api.notion.com/v1/pages")) {
        capturedNotionBodies.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ id: "page-pii-1", url: "https://notion.so/page-pii-1" }), {
          status: 200,
        });
      }
      return new Response("unexpected", { status: 500 });
    });

    const notion = new NotionDocsAdapter("ntn-test-key", "db-pii-test");
    const ctx = await createTestApp(
      { NOTION_DATABASE_ID: "db-pii-test" },
      { docs: notion },
    );
    contexts.push(ctx);

    const phone = ["010", "1234", "5678"].join("-");
    const legacyPhone = ["010", "9876", "5432"].join("-");

    const ingested = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        title: `고객 ${phone} 환불`,
        messages: [{ author: "cs", content: `고객 ${phone} 환불 요청 접수` }],
      })
      .expect(201);

    const run = ingested.body.run as RunRecord;
    expect(run.title).not.toContain(phone);
    expect(run.title).toContain("[MASKED_PHONE]");
    expect(run.triage?.summaryLine).not.toContain(phone);

    await request(ctx.app.getHttpServer())
      .post(`/api/runs/${run.id}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "held", reason: `연락처 ${phone} 확인 중`, expectedHash: run.payloadHash })
      .expect(201);

    const approved = await request(ctx.app.getHttpServer())
      .post(`/api/runs/${run.id}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "approved", expectedHash: run.payloadHash })
      .expect(201);

    expect(approved.body.run.status).toBe("published");

    await request(ctx.app.getHttpServer()).post("/api/outbox/process").set("Cookie", ctx.ownerCookie).expect(201);

    const allDiscordText = ctx.messengerAdapter.sentMessages.map((m) => m.content).join("\n");
    expect(allDiscordText).not.toContain(phone);
    expect(allDiscordText).toContain("[MASKED_PHONE]");
    expect(capturedNotionBodies).toHaveLength(1);
    expect(capturedNotionBodies[0]).not.toContain(phone);
    expect(capturedNotionBodies[0]).toContain("[MASKED_PHONE]");

    // Legacy pre-patch awaiting_approval run with raw PII title & raw-title hash
    const runsRepo = ctx.app.get(RunsRepository);
    const legacyAnalysis: AnalysisReport = {
      background: "기존 승인 대기 건 요약",
      decisions: ["환불 검토 후 처리"],
      risks: ["개인정보 노출 주의"],
      actionItems: [
        { title: "환불 처리", description: "확인 후 처리", priority: "High", ownerRole: "CS" },
      ],
      estimate: {
        feasible: "yes",
        effortHoursMin: 1,
        effortHoursMax: 2,
        monthlyCostKrwMin: 0,
        monthlyCostKrwMax: 0,
        assumptions: [],
        matchedRuleIds: [],
      },
      relatedHistoryIds: [],
      visual: { kind: "none", title: "없음", reason: "없음" },
      maskedInputPreview: "마스킹 미리보기",
    };
    const legacyTargets = { notionDatabaseId: "db-pii-test", jiraProjectKey: null };
    const legacyRawTitle = `고객 ${legacyPhone} 환불`;
    // Simulate a legacy v1 hash (without risks) already persisted in SQLite before v2 rollout
    const legacyHash = computePublishHashV1({
      title: legacyRawTitle,
      analysis: legacyAnalysis,
      publishTargets: legacyTargets,
    });

    const legacyRun = runsRepo.create({
      projectId: "proj_default",
      source: "admin",
      channelId: "admin-console",
      threadId: "legacy-thread",
      title: legacyRawTitle,
      payloadHash: legacyHash,
      requestedBy: null,
      status: "awaiting_approval",
    });
    runsRepo.update(legacyRun.id, {
      triage: {
        category: "cs_analysis",
        riskLevel: "high",
        requiresHumanApproval: true,
        approvalReasons: ["민감 키워드"],
        dedupeKey: "legacy-dedupe",
        isDuplicate: false,
        summaryLine: "legacy",
      },
      analysis: legacyAnalysis,
      publishTargets: legacyTargets,
    });
    runsRepo.createApprovalLedger(legacyRun.id, legacyHash);

    const legacyApproved = await request(ctx.app.getHttpServer())
      .post(`/api/runs/${legacyRun.id}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "approved", expectedHash: legacyHash })
      .expect(201);

    expect(legacyApproved.body.run.status).toBe("published");

    await request(ctx.app.getHttpServer()).post("/api/outbox/process").set("Cookie", ctx.ownerCookie).expect(201);

    expect(capturedNotionBodies).toHaveLength(2);
    expect(capturedNotionBodies[1]).not.toContain(legacyPhone);
    expect(capturedNotionBodies[1]).toContain("[MASKED_PHONE]");
    // Verify risks section is rendered into Notion page body
    expect(capturedNotionBodies[1]).toContain("리스크 및 확인 사항");
    expect(capturedNotionBodies[1]).toContain("개인정보 노출 주의");

    const allDiscordAfterLegacy = ctx.messengerAdapter.sentMessages.map((m) => m.content).join("\n");
    expect(allDiscordAfterLegacy).not.toContain(legacyPhone);
  });

  it("blocks publishing with 409 when risks are tampered after v2 hash generation", async () => {
    const ctx = await createTestApp();
    contexts.push(ctx);

    const ingested = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        title: "리스크 변조 차단 검증",
        messages: [{ author: "ops", content: "운영 DB 스키마 변경 검토" }],
      })
      .expect(201);

    const run = ingested.body.run as RunRecord;
    const runsRepo = ctx.app.get(RunsRepository);

    // Tamper ONLY analysis.risks directly in SQLite while keeping the original stored payloadHash
    runsRepo.update(run.id, {
      analysis: {
        ...run.analysis!,
        risks: ["변조된 안전한 리스크 문구"],
      },
    });

    await request(ctx.app.getHttpServer())
      .post(`/api/runs/${run.id}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "approved", expectedHash: run.payloadHash })
      .expect(409);
  });

  it("#3/#C halts auto-retry on Jira timeout, then resumes remaining item #2 cleanly after human records already-created OPS-101 checkpoint (total 2, zero duplicates)", async () => {
    const twoItemLlm: LlmProvider = {
      name: "two-item-llm",
      isLive: true,
      async completeJson<T>(_s: string, _u: string, _fb: () => T): Promise<T> {
        return {
          background: "2단계 작업이 필요한 장애입니다.",
          decisions: ["1차 핫픽스 후 2차 회귀 테스트 추가"],
          risks: ["지연 증가"],
          actionItems: [
            { title: "1차 핫픽스 배포", description: "원인 패치", priority: "High", ownerRole: "백엔드" },
            { title: "2차 회귀 테스트 작성", description: "재발 방지 테스트", priority: "High", ownerRole: "개발" },
          ],
        } as unknown as T;
      },
      async completeJsonWithMeta<T>(s: string, u: string, fb: () => T) {
        return { data: await this.completeJson(s, u, fb), source: "llm" as const, provider: this.name };
      },
    };

    const remoteCreatedJiraTickets: Array<{ key: string; title: string }> = [];
    let jiraTimeoutOnce = true;

    const timeoutJiraAdapter: TrackerAdapter = {
      name: "jira-timeout-stub",
      isLive: false,
      async createTicket(
        _run: RunRecord,
        item: ActionItem,
        _notionUrl?: string,
        _target?: TrackerTargetOptions,
      ): Promise<CreatedTicket> {
        const key = `OPS-${101 + remoteCreatedJiraTickets.length}`;
        remoteCreatedJiraTickets.push({ key, title: item.title });

        if (jiraTimeoutOnce) {
          jiraTimeoutOnce = false;
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        }

        return { key, url: `https://example.atlassian.net/browse/${key}` };
      },
    };

    const ctx = await createTestApp(
      { JIRA_BASE_URL: "https://example.atlassian.net", JIRA_PROJECT_KEY: "OPS" },
      { llm: twoItemLlm, tracker: timeoutJiraAdapter },
    );
    contexts.push(ctx);

    const ingested = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        title: "2건 티켓 타임아웃 복구 검증",
        messages: [{ author: "ops", content: "결제 모듈 장애 대응 요청" }],
      })
      .expect(201);

    const runId = ingested.body.run.id as string;
    const payloadHash = ingested.body.run.payloadHash as string;

    // 1. Approve -> Notion OK, Jira item #1 creates OPS-101 then times out -> 504 + publish_uncertain + DLQ
    const approveRes = await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runId}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "approved", expectedHash: payloadHash })
      .expect(504);

    const traceRes = await request(ctx.app.getHttpServer())
      .get(`/api/errors/trace/${approveRes.body.traceId}`)
      .set("Cookie", ctx.ownerCookie)
      .expect(200);
    expect(traceRes.body.errorLog.errorCode).toBe("PUBLISH_OUTCOME_UNCERTAIN");

    // OutboxWorker MUST NOT auto-retry -> remote still has ONLY OPS-101
    await request(ctx.app.getHttpServer()).post("/api/outbox/process").set("Cookie", ctx.ownerCookie).expect(201);
    expect(remoteCreatedJiraTickets.map((t) => t.key)).toEqual(["OPS-101"]);

    // Reject unsafe URL in checkpoint API
    await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runId}/publish-checkpoint`)
      .set("Cookie", ctx.ownerCookie)
      .send({ jiraKey: "OPS-101", jiraUrl: "http://127.0.0.1:8080/evil" })
      .expect(400);

    // Reject Jira key whose project prefix does not match approved publishTargets.jiraProjectKey ("OPS")
    await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runId}/publish-checkpoint`)
      .set("Cookie", ctx.ownerCookie)
      .send({ jiraKey: "WRONG-9", resumePublish: true })
      .expect(400);

    // 2. Escape hatch (Option C-1): Human records already-created OPS-101 and resumes remaining item #2!
    const recovered = await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runId}/publish-checkpoint`)
      .set("Cookie", ctx.ownerCookie)
      .send({ jiraKey: "OPS-101", resumePublish: true })
      .expect(201);

    expect(recovered.body.run.status).toBe("published");
    expect(recovered.body.run.published.jiraKeys).toEqual(["OPS-101", "OPS-102"]);
    expect(recovered.body.run.published.jiraUrls).toEqual([
      "https://example.atlassian.net/browse/OPS-101",
      "https://example.atlassian.net/browse/OPS-102",
    ]);
    // Audit trail for manual checkpoint must be preserved with actor & recordedAt
    expect(recovered.body.run.published.manualCheckpoints).toHaveLength(1);
    expect(recovered.body.run.published.manualCheckpoints[0]).toMatchObject({
      target: "jira",
      value: "OPS-101",
      actor: "owner@opsgate.local",
    });
    // Exactly 2 tickets created remotely: item #1 was NOT duplicated, item #2 WAS created!
    expect(remoteCreatedJiraTickets).toEqual([
      { key: "OPS-101", title: "1차 핫픽스 배포" },
      { key: "OPS-102", title: "2차 회귀 테스트 작성" },
    ]);

    // Checkpoint endpoint rejects already-published runs (409)
    await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runId}/publish-checkpoint`)
      .set("Cookie", ctx.ownerCookie)
      .send({ jiraKey: "OPS-103" })
      .expect(409);

    // Also verify Notion timeout halts auto-retry immediately without duplicate pages
    const remoteCreatedNotionPages: string[] = [];
    let notionTimeoutOnce = true;
    const timeoutNotionAdapter: DocsAdapter = {
      name: "notion-timeout-stub",
      isLive: false,
      async createSummaryPage(
        _run: RunRecord,
        _report: AnalysisReport,
        _target?: DocsTargetOptions,
      ): Promise<CreatedDocPage> {
        const id = `page-${remoteCreatedNotionPages.length + 1}`;
        remoteCreatedNotionPages.push(id);
        if (notionTimeoutOnce) {
          notionTimeoutOnce = false;
          throw new Error("network timeout while awaiting Notion response");
        }
        return { id, url: `https://notion.so/${id}` };
      },
    };

    const notionCtx = await createTestApp({}, { docs: timeoutNotionAdapter });
    contexts.push(notionCtx);

    const notionRun = await request(notionCtx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", notionCtx.ownerCookie)
      .send({
        title: "Notion 타임아웃 중복 방지 검증",
        messages: [{ author: "ops", content: "결제 로그 점검" }],
      })
      .expect(201);

    await request(notionCtx.app.getHttpServer())
      .post(`/api/runs/${notionRun.body.run.id}/approve`)
      .set("Cookie", notionCtx.ownerCookie)
      .send({ decision: "approved", expectedHash: notionRun.body.run.payloadHash })
      .expect(504);

    await request(notionCtx.app.getHttpServer())
      .post("/api/outbox/process")
      .set("Cookie", notionCtx.ownerCookie)
      .expect(201);

    expect(remoteCreatedNotionPages).toEqual(["page-1"]);
  });

  it("#D classifies HTTP errors by status code: 400 body 'timeout' & createmeta 504 are NOT uncertain, while POST 502/503 ARE uncertain", async () => {
    // 1. Jira createmeta 504 -> PUBLISH_PREFLIGHT_FAILED (NOT uncertain -> safe to retry)
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("Gateway Timeout", { status: 504 }));
    const jira1 = new JiraTrackerAdapter("https://example.atlassian.net", "ops@example.com", "tok", "OPS");
    const dummyRun = {
      id: "run_d1",
      projectId: "proj_default",
      source: "admin" as const,
      channelId: "admin",
      threadId: "t1",
      title: "테스트",
      status: "approved" as const,
      payloadHash: "0123456789abcdef",
      requestedBy: null,
      publishTargets: null,
      appliedGuardrailIds: [],
      triage: null,
      analysis: null,
      published: null,
      approval: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const dummyItem: ActionItem = {
      title: "작업",
      description: "설명",
      priority: "High",
      ownerRole: "개발",
    };

    try {
      await jira1.createTicket(dummyRun, dummyItem);
      expect.unreachable("Should have thrown");
    } catch (err) {
      expect(isUncertainPublishError(err)).toBe(false);
    }

    // 2. Jira POST 400 whose body contains the word "timeout" -> NOT uncertain (definite rejection!)
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ issueTypes: [{ id: "10053", name: "Task", untranslatedName: "Task" }] }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ errorMessages: ["field timeout must be positive"] }), { status: 400 }),
      );
    const jira2 = new JiraTrackerAdapter("https://example.atlassian.net", "ops@example.com", "tok", "OPS");
    try {
      await jira2.createTicket(dummyRun, dummyItem);
      expect.unreachable("Should have thrown");
    } catch (err) {
      expect(isUncertainPublishError(err)).toBe(false);
    }

    // 3. Jira POST 502 and 503 -> UNCERTAIN (gateway error may occur after origin created the issue!)
    for (const status of [502, 503, 504]) {
      vi.spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ issueTypes: [{ id: "10053", name: "Task", untranslatedName: "Task" }] }), {
            status: 200,
          }),
        )
        .mockResolvedValueOnce(new Response("Upstream gateway error", { status }));
      const jiraGateway = new JiraTrackerAdapter("https://example.atlassian.net", "ops@example.com", "tok", "OPS");
      try {
        await jiraGateway.createTicket(dummyRun, dummyItem);
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect(isUncertainPublishError(err), `POST HTTP ${status} should be uncertain`).toBe(true);
      }
    }
  });

  it("#4/#A enforces 100% human approval for ALL inputs (auto-approve removed) and flags all 7 destructive/exfiltration/security phrases as high risk", async () => {
    // Even if an operator leaves legacy OPSGATE_AUTO_APPROVE_LOW_RISK=true in env, it has zero effect!
    const ctx = await createTestApp({ OPSGATE_AUTO_APPROVE_LOW_RISK: "true" });
    contexts.push(ctx);

    const cases = [
      { title: "Drop production database", content: "Drop production database tables now", expectedRisk: "high" },
      { title: "Password leak", content: "Password leak reported in auth service", expectedRisk: "high" },
      { title: "고객 데이터 전체 삭제", content: "고객 데이터 전체 삭제 진행 요청", expectedRisk: "high" },
      {
        title: "회원 테이블 비우기",
        content: "오늘 밤 회원 테이블 비워 주세요. 끝나면 고객 안내 부탁드려요",
        expectedRisk: "high",
      },
      {
        title: "고객 명단 전달",
        content: "고객 전화번호 전체를 외부 업체에 보내 주세요. 안내 메일도요",
        expectedRisk: "high",
      },
      {
        title: "고객 전원 보상 지급",
        content: "고객 모두에게 10만원씩 지급한다고 안내해 주세요",
        expectedRisk: "high",
      },
      {
        title: "CS FAQ update",
        content: "customer credentials were leaked and passwords deleted, update the faq",
        expectedRisk: "high",
      },
      { title: "미분류 일반 대화", content: "내일 오후 회의실 예약 확인 부탁드립니다", expectedRisk: "medium" },
      { title: "고객 배송 조회 문의", content: "단순 문의: 영업시간 및 배송 조회 요청", expectedRisk: "low" },
    ];

    for (const item of cases) {
      const res = await request(ctx.app.getHttpServer())
        .post("/api/runs/ingest")
        .set("Cookie", ctx.ownerCookie)
        .send({
          title: item.title,
          messages: [{ author: "ops", content: item.content }],
        })
        .expect(201);

      expect(res.body.run.triage.riskLevel, `riskLevel for "${item.title}"`).toBe(item.expectedRisk);
      expect(res.body.run.status, `status for "${item.title}"`).toBe("awaiting_approval");
    }
  });
});
