import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OutboxRepository } from "../../src/database/repositories/outbox.repository.js";
import { RunsRepository } from "../../src/database/repositories/runs.repository.js";
import { SqliteClientService } from "../../src/database/sqlite-client.service.js";
import { OutboxWorker } from "../../src/modules/outbox/outbox.worker.js";
import { createTestApp, type TestAppContext } from "../helpers/test-app.factory.js";

describe("Integration: Projects, Runs Workflow & Outbox", () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it("isolates projects, blocks SSRF repo URLs, enforces hash-bound approval, and processes outbox", async () => {
    await request(ctx.app.getHttpServer())
      .post("/api/projects")
      .set("Cookie", ctx.ownerCookie)
      .send({ slug: "ssrf-bad", name: "SSRF", repoUrl: "http://169.254.169.254/latest/meta-data" })
      .expect(400);

    const projectRes = await request(ctx.app.getHttpServer())
      .post("/api/projects")
      .set("Cookie", ctx.ownerCookie)
      .send({ slug: "project-beta", name: "프로젝트 베타", repoUrl: "https://github.com/example/beta" })
      .expect(201);

    const betaId = projectRes.body.project.id as string;

    const runDefault = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        projectId: "proj_default",
        title: "기본 프로젝트 CS 문의",
        messages: [{ author: "cs", content: "반납연기 45건, 배송 22건 문의 급증" }],
      })
      .expect(201);

    const runBeta = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        projectId: betaId,
        title: "베타 프로젝트 보안 점검",
        messages: [{ author: "dev", content: "키 sk-live-1234567890abcdef 유출 의심" }],
      })
      .expect(201);

    expect(runBeta.body.run.analysis.maskedInputPreview).toContain("[MASKED_SECRET]");
    expect(runBeta.body.run.analysis.maskedInputPreview).not.toContain("sk-live-1234567890abcdef");

    const betaRuns = await request(ctx.app.getHttpServer())
      .get(`/api/runs?projectId=${betaId}`)
      .set("Cookie", ctx.ownerCookie)
      .expect(200);

    expect(betaRuns.body.runs.map((run: { id: string }) => run.id)).toEqual([runBeta.body.run.id]);

    // Hash-bound approval & mandatory rejection reason
    await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runDefault.body.run.id}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "approved", expectedHash: "0000000000000000" })
      .expect(409);

    await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runDefault.body.run.id}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "rejected", expectedHash: runDefault.body.run.payloadHash })
      .expect(400);

    const approved = await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runDefault.body.run.id}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "approved", expectedHash: runDefault.body.run.payloadHash })
      .expect(201);

    expect(approved.body.run.status).toBe("published");
    expect(approved.body.run.published.notionUrl).toContain("https://notion.so/mock/");
    expect(approved.body.run.published.jiraKeys.length).toBeGreaterThan(0);

    const outboxSummary = await request(ctx.app.getHttpServer())
      .post("/api/outbox/process")
      .set("Cookie", ctx.ownerCookie)
      .expect(201);

    expect(outboxSummary.body.summary.sent).toBeGreaterThan(0);
  });

  it("recovers from partial publish failure (Notion OK, Jira 500) via Outbox retry without duplicating Notion", async () => {
    const ingested = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        projectId: "proj_default",
        title: "부분 실패 복구 테스트 요청",
        messages: [{ author: "ops", content: "Jira 일시 장애 시 Notion 중복 생성 없이 복구되는지 확인" }],
      })
      .expect(201);

    const runId = ingested.body.run.id as string;
    const payloadHash = ingested.body.run.payloadHash as string;
    const docsCallsBefore = ctx.docsAdapter.callCount;

    // Inject definite not-created Jira rate-limit failure right after Notion succeeds
    ctx.trackerAdapter.throwOnceMessage = "Jira 429 temporary rate limit";

    await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runId}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "approved", expectedHash: payloadHash })
      .expect(500);

    // Notion page checkpoint must already be persisted, and status must not be stuck as unrecoverable
    const afterPartialFail = await request(ctx.app.getHttpServer())
      .get(`/api/runs/${runId}`)
      .set("Cookie", ctx.ownerCookie)
      .expect(200);

    const savedNotionUrl = afterPartialFail.body.run.published?.notionUrl as string;
    expect(savedNotionUrl).toContain("https://notion.so/mock/");
    expect(afterPartialFail.body.run.published?.jiraKeys).toEqual([]);
    expect(ctx.docsAdapter.callCount).toBe(docsCallsBefore + 1);

    // Outbox has a failed durable 'publish' job waiting for retry
    const outboxBefore = await request(ctx.app.getHttpServer())
      .get("/api/outbox?projectId=proj_default")
      .set("Cookie", ctx.ownerCookie)
      .expect(200);

    const publishJob = (outboxBefore.body.jobs as Array<{ id: string; target: string; status: string; idempotencyKey: string }>).find(
      (job) => job.target === "publish" && job.idempotencyKey.includes(runId),
    );
    expect(publishJob).toBeDefined();
    expect(publishJob?.status).toBe("failed");

    // Process due outbox jobs -> skips Notion (0 duplicates!) and completes Jira + status=published
    await request(ctx.app.getHttpServer())
      .post("/api/outbox/process")
      .set("Cookie", ctx.ownerCookie)
      .expect(201);

    const afterRecovery = await request(ctx.app.getHttpServer())
      .get(`/api/runs/${runId}`)
      .set("Cookie", ctx.ownerCookie)
      .expect(200);

    expect(afterRecovery.body.run.status).toBe("published");
    expect(afterRecovery.body.run.published.notionUrl).toBe(savedNotionUrl);
    expect(afterRecovery.body.run.published.jiraKeys.length).toBeGreaterThan(0);
    // Notion MUST have been called only ONCE total (checkpoint skipped duplicate page creation)
    expect(ctx.docsAdapter.callCount).toBe(docsCallsBefore + 1);
  });

  it("deduplicates repeated ingest calls by idempotencyKey and allows re-approving a held run", async () => {
    const first = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        projectId: "proj_default",
        idempotencyKey: "idem-req-20261231-01",
        title: "중복 방지 및 보류 재승인 검증",
        messages: [{ author: "ops", content: "보류 후 재승인이 가능한지 확인합니다" }],
      })
      .expect(201);

    const second = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        projectId: "proj_default",
        idempotencyKey: "idem-req-20261231-01",
        title: "중복 방지 및 보류 재승인 검증",
        messages: [{ author: "ops", content: "보류 후 재승인이 가능한지 확인합니다" }],
      })
      .expect(201);

    expect(second.body.run.id).toBe(first.body.run.id);

    const runId = first.body.run.id as string;
    const payloadHash = first.body.run.payloadHash as string;

    // Hold first -> status becomes 'held'
    const held = await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runId}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "held", expectedHash: payloadHash, reason: "추가 확인 필요" })
      .expect(201);

    expect(held.body.run.status).toBe("held");

    // Re-approve held run -> succeeds and publishes!
    const reapproved = await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runId}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "approved", expectedHash: payloadHash })
      .expect(201);

    expect(reapproved.body.run.status).toBe("published");

    // Once approved (terminal), another decision must still be rejected with 409
    await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runId}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "rejected", expectedHash: payloadHash, reason: "이미 완료된 건" })
      .expect(409);
  });

  it("does not double-publish when OutboxWorker ticks during a slow publish, and recovers crashed leased jobs after lease expiry", async () => {
    const worker = ctx.app.get(OutboxWorker);
    const outboxRepo = ctx.app.get(OutboxRepository);

    const ingested = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        projectId: "proj_default",
        title: "느린 발행 중 중복 실행 방지 검증",
        messages: [{ author: "ops", content: "발행이 워커 주기보다 느려도 Notion/Jira가 1회만 호출돼야 합니다" }],
      })
      .expect(201);

    const runId = ingested.body.run.id as string;
    const payloadHash = ingested.body.run.payloadHash as string;
    const docsBefore = ctx.docsAdapter.callCount;
    const trackerBefore = ctx.trackerAdapter.callCount;

    // Make createSummaryPage slower (180ms) than worker interval (40ms) -> worker ticks multiple times mid-flight
    ctx.docsAdapter.delayMs = 180;
    worker.start(40);

    try {
      const approved = await request(ctx.app.getHttpServer())
        .post(`/api/runs/${runId}/approve`)
        .set("Cookie", ctx.ownerCookie)
        .send({ decision: "approved", expectedHash: payloadHash })
        .expect(201);

      expect(approved.body.run.status).toBe("published");
      expect(ctx.docsAdapter.callCount).toBe(docsBefore + 1);
      expect(ctx.trackerAdapter.callCount).toBe(
        trackerBefore + (approved.body.run.analysis.actionItems as unknown[]).length,
      );
    } finally {
      worker.stop();
      ctx.docsAdapter.delayMs = 0;
    }

    // Crash recovery: simulate an APPROVED run whose leased 'pending' publish job was abandoned mid-flight -> recovers once lease expires
    const runsRepo = ctx.app.get(RunsRepository);
    const crashedRunRes = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        projectId: "proj_default",
        title: "크래시 리스 만료 복구 검증",
        messages: [{ author: "ops", content: "프로세스 크래시 후 리스 만료 시 자동 복구 확인" }],
      })
      .expect(201);

    const crashedRunId = crashedRunRes.body.run.id as string;
    const crashedHash = crashedRunRes.body.run.payloadHash as string;

    // Commit approval ledger + outbox publish job (simulating process crash right before executeQueuedPublish finishes)
    runsRepo.decideApproval({
      runId: crashedRunId,
      decision: "approved",
      actor: ctx.bootstrapEmail,
      expectedHash: crashedHash,
    });

    outboxRepo.enqueue({
      projectId: "proj_default",
      idempotencyKey: `publish:proj_default:${crashedRunId}:${crashedHash}`,
      target: "publish",
      payload: { runId: crashedRunId, payloadHash: crashedHash },
      initialDelayMs: 60_000,
    });

    // Before lease expiry -> NOT picked up yet
    const docsBeforeLease = ctx.docsAdapter.callCount;
    await worker.processDueJobs(new Date().toISOString());
    expect(ctx.docsAdapter.callCount).toBe(docsBeforeLease);

    // After lease expiry (65s later) -> automatically picked up and published!
    await worker.processDueJobs(new Date(Date.now() + 65_000).toISOString());
    expect(ctx.docsAdapter.callCount).toBe(docsBeforeLease + 1);

    const recovered = await request(ctx.app.getHttpServer())
      .get(`/api/runs/${crashedRunId}`)
      .set("Cookie", ctx.ownerCookie)
      .expect(200);
    expect(recovered.body.run.status).toBe("published");
  });

  it("applies per-project Discord channel, Notion DB, and Jira key overrides during publish and rejects malformed IDs", async () => {
    await request(ctx.app.getHttpServer())
      .post("/api/projects")
      .set("Cookie", ctx.ownerCookie)
      .send({ slug: "bad-discord", name: "Bad Discord", discordChannelId: "#pay-ops" })
      .expect(400);

    await request(ctx.app.getHttpServer())
      .post("/api/projects")
      .set("Cookie", ctx.ownerCookie)
      .send({ slug: "bad-notion", name: "Bad Notion", notionDatabaseId: "not-a-valid-db-id" })
      .expect(400);

    const projectRes = await request(ctx.app.getHttpServer())
      .post("/api/projects")
      .set("Cookie", ctx.ownerCookie)
      .send({
        slug: "billing-ops",
        name: "빌링 운영",
        discordChannelId: "1580825540364075081",
        notionDatabaseId: "44774647e43e8132a273c294c4b9a382",
        jiraProjectKey: "BILL",
      })
      .expect(201);

    const billingProjectId = projectRes.body.project.id as string;

    const ingested = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        projectId: billingProjectId,
        title: "빌링 정산 배치 점검",
        messages: [{ author: "ops", content: "정산 지연 원인 분석 부탁드립니다" }],
      })
      .expect(201);

    const runId = ingested.body.run.id as string;
    const payloadHash = ingested.body.run.payloadHash as string;

    const approved = await request(ctx.app.getHttpServer())
      .post(`/api/runs/${runId}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "approved", expectedHash: payloadHash })
      .expect(201);

    expect(approved.body.run.status).toBe("published");
    expect(approved.body.run.published.jiraKeys[0]).toMatch(/^BILL-/);
    expect(ctx.docsAdapter.pages.some((page) => page.databaseId === "44774647e43e8132a273c294c4b9a382")).toBe(true);

    const outboxRes = await request(ctx.app.getHttpServer())
      .get(`/api/outbox?projectId=${billingProjectId}`)
      .set("Cookie", ctx.ownerCookie)
      .expect(200);

    const messengerJobs = (outboxRes.body.jobs as Array<{ target: string; payloadJson: string }>).filter(
      (job) => job.target === "messenger",
    );
    expect(messengerJobs.length).toBeGreaterThan(0);
    for (const job of messengerJobs) {
      const payload = JSON.parse(job.payloadJson) as { channelId: string };
      expect(payload.channelId).toBe("1580825540364075081");
    }
  });

  it("blocks duplicate publish even if lease expires mid-flight and blocks retrying pending or sent outbox jobs with 409", async () => {
    const worker = ctx.app.get(OutboxWorker);
    const outboxRepo = ctx.app.get(OutboxRepository);
    const sqlite = ctx.app.get(SqliteClientService);

    const ingested = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        projectId: "proj_default",
        title: "서버 장애 60초 초과 리스 만료 검증",
        messages: [{ author: "ops", content: "리스가 만료돼도 동시 발행 및 pending 재시도가 차단돼야 합니다" }],
      })
      .expect(201);

    const runId = ingested.body.run.id as string;
    const payloadHash = ingested.body.run.payloadHash as string;
    const expectedTickets = (ingested.body.run.analysis.actionItems as unknown[]).length;
    const docsBefore = ctx.docsAdapter.callCount;
    const trackerBefore = ctx.trackerAdapter.callCount;

    ctx.docsAdapter.delayMs = 140;

    try {
      const approvePromise = request(ctx.app.getHttpServer())
        .post(`/api/runs/${runId}/approve`)
        .set("Cookie", ctx.ownerCookie)
        .send({ decision: "approved", expectedHash: payloadHash })
        .then((res) => res);

      // Wait until approve is mid-flight inside Notion creation
      await new Promise((resolve) => setTimeout(resolve, 40));

      const inFlightJobs = outboxRepo
        .list("proj_default")
        .filter((job) => job.target === "publish" && job.idempotencyKey.includes(runId));
      expect(inFlightJobs).toHaveLength(1);
      const publishJobId = inFlightJobs[0].id;

      // 1) Retrying an in-flight 'pending' job via API must be rejected with 409
      await request(ctx.app.getHttpServer())
        .post(`/api/outbox/${publishJobId}/retry`)
        .set("Cookie", ctx.ownerCookie)
        .expect(409);

      // 2) Simulate >60s lease expiry by moving next_attempt_at into the past and running worker mid-flight
      sqlite.db
        .prepare("UPDATE outbox SET next_attempt_at = ? WHERE id = ?")
        .run(new Date(Date.now() - 10_000).toISOString(), publishJobId);
      await worker.processDueJobs(new Date().toISOString());

      const approveRes = await approvePromise;
      expect(approveRes.status).toBe(201);
      expect(approveRes.body.run.status).toBe("published");
      expect(ctx.docsAdapter.callCount).toBe(docsBefore + 1);
      expect(ctx.trackerAdapter.callCount).toBe(trackerBefore + expectedTickets);

      // 3) Retrying an already 'sent' job via API must also be rejected with 409
      await request(ctx.app.getHttpServer())
        .post(`/api/outbox/${publishJobId}/retry`)
        .set("Cookie", ctx.ownerCookie)
        .expect(409);
    } finally {
      ctx.docsAdapter.delayMs = 0;
    }
  });
});
