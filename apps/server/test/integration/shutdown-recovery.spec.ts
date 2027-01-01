import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import type { ActionItem, RunRecord } from "@opsgate/shared";
import { ErrorLogsRepository } from "../../src/database/repositories/error-logs.repository.js";
import { OutboxRepository } from "../../src/database/repositories/outbox.repository.js";
import { RunsRepository } from "../../src/database/repositories/runs.repository.js";
import type {
  CreatedTicket,
  LlmProvider,
  TrackerAdapter,
  TrackerTargetOptions,
} from "../../src/integrations/integrations.types.js";
import { OutboxWorker } from "../../src/modules/outbox/outbox.worker.js";
import { createTestApp, type TestAppContext } from "../helpers/test-app.factory.js";

function createTwoItemLlm(): LlmProvider {
  return {
    name: "two-item-shutdown-llm",
    isLive: true,
    async completeJson<T>(_s: string, _u: string, _fb: () => T): Promise<T> {
      return {
        background: "종료 안전성 테스트용 2단계 작업입니다.",
        decisions: ["1차 티켓 생성 후 2차 티켓 생성"],
        risks: ["종료 중 중복 생성 주의"],
        actionItems: [
          { title: "1번 작업 티켓", description: "첫 번째 티켓", priority: "High", ownerRole: "백엔드" },
          { title: "2번 작업 티켓", description: "두 번째 티켓", priority: "High", ownerRole: "개발" },
        ],
      } as unknown as T;
    },
    async completeJsonWithMeta<T>(s: string, u: string, fb: () => T) {
      return { data: await this.completeJson(s, u, fb), source: "llm" as const, provider: this.name };
    },
  };
}

describe("Graceful Shutdown Drain & Crash-Safe inFlightStep Recovery (Option A)", () => {
  const tempDirs: string[] = [];
  const contexts: TestAppContext[] = [];

  afterEach(async () => {
    while (contexts.length > 0) {
      const ctx = contexts.pop();
      if (ctx) {
        try {
          await ctx.close();
        } catch {
          // already closed by test
        }
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("drains in-flight Jira item #1 on graceful shutdown, checkpoints OPS-1 before closing SQLite, and resumes item #2 on restart with ZERO duplicates", async () => {
    const dir = mkdtempSync(join(tmpdir(), "opsgate-shutdown-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "opsgate.sqlite");

    const remoteCreated: Array<{ key: string; title: string }> = [];
    let notifyFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      notifyFirstStarted = resolve;
    });

    const slowTracker: TrackerAdapter = {
      name: "slow-jira-stub",
      isLive: false,
      async createTicket(
        _run: RunRecord,
        item: ActionItem,
        _notionUrl?: string,
        _target?: TrackerTargetOptions,
      ): Promise<CreatedTicket> {
        const idx = remoteCreated.length + 1;
        if (idx === 1) {
          notifyFirstStarted();
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        const key = `OPS-${idx}`;
        remoteCreated.push({ key, title: item.title });
        return { key, url: `https://example.atlassian.net/browse/${key}` };
      },
    };

    const app1 = await createTestApp(
      { OPSGATE_DB_PATH: dbPath, JIRA_BASE_URL: "https://example.atlassian.net" },
      { llm: createTwoItemLlm(), tracker: slowTracker },
    );
    contexts.push(app1);

    const ingested = await request(app1.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", app1.ownerCookie)
      .send({
        title: "정상 종료 중 Jira 중복 방지 검증",
        messages: [{ author: "ops", content: "결제 모듈 배포 점검" }],
      })
      .expect(201);

    const runId = ingested.body.run.id as string;
    const payloadHash = ingested.body.run.payloadHash as string;

    // Trigger approval (starts Notion -> slow Jira #1), then invoke graceful app1.close() the instant Jira #1 is in-flight!
    // Note: supertest requests are lazy thenables, so `.then((r) => r)` dispatches immediately.
    const approvePromise = request(app1.app.getHttpServer())
      .post(`/api/runs/${runId}/approve`)
      .set("Cookie", app1.ownerCookie)
      .send({ decision: "approved", expectedHash: payloadHash })
      .then((res) => res);

    await firstStarted;
    const closePromise = app1.close();

    const [approveRes] = await Promise.all([approvePromise, closePromise]);

    // Approval must succeed cleanly (NOT 500), Jira #1 (OPS-1) must be checkpointed, and Jira #2 must NOT have started yet
    expect(approveRes.status).toBe(201);
    expect(approveRes.body.run.published.jiraKeys).toEqual(["OPS-1"]);
    expect(remoteCreated).toEqual([{ key: "OPS-1", title: "1번 작업 티켓" }]);

    // Restart app2 against the EXACT SAME SQLite DB -> OutboxWorker immediately resumes at item #2!
    const app2 = await createTestApp(
      { OPSGATE_DB_PATH: dbPath, JIRA_BASE_URL: "https://example.atlassian.net" },
      { llm: createTwoItemLlm(), tracker: slowTracker },
    );
    contexts.push(app2);

    const beforeResume = await request(app2.app.getHttpServer())
      .get(`/api/runs/${runId}`)
      .set("Cookie", app2.ownerCookie)
      .expect(200);
    expect(beforeResume.body.run.status).toBe("approved");
    expect(beforeResume.body.run.published.jiraKeys).toEqual(["OPS-1"]);
    expect(beforeResume.body.run.published.inFlightStep).toBeUndefined();

    // Immediately runnable (lease released cleanly on graceful shutdown — no 53s wait!)
    await app2.app.get(OutboxWorker).processDueJobs();

    const afterResume = await request(app2.app.getHttpServer())
      .get(`/api/runs/${runId}`)
      .set("Cookie", app2.ownerCookie)
      .expect(200);

    expect(afterResume.body.run.status).toBe("published");
    expect(afterResume.body.run.published.jiraKeys).toEqual(["OPS-1", "OPS-2"]);
    expect(remoteCreated).toEqual([
      { key: "OPS-1", title: "1번 작업 티켓" },
      { key: "OPS-2", title: "2번 작업 티켓" },
    ]);
  });

  it("halts abruptly crashed runs (persisted inFlightStep) as publish_uncertain on startup, prevents auto-duplication, and allows manual Outbox retry after human verification", async () => {
    const dir = mkdtempSync(join(tmpdir(), "opsgate-crash-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "opsgate.sqlite");

    const remoteCreated: string[] = [];
    const countingTracker: TrackerAdapter = {
      name: "counting-jira",
      isLive: false,
      async createTicket(_run, _item): Promise<CreatedTicket> {
        const key = `OPS-${100 + remoteCreated.length + 1}`;
        remoteCreated.push(key);
        return { key, url: `https://example.atlassian.net/browse/${key}` };
      },
    };

    // 1. Seed a run that simulates an abrupt SIGKILL right after persisting `inFlightStep` before Jira #1 returned
    const app1 = await createTestApp(
      { OPSGATE_DB_PATH: dbPath },
      { llm: createTwoItemLlm(), tracker: countingTracker },
    );
    contexts.push(app1);

    const ingested = await request(app1.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", app1.ownerCookie)
      .send({
        title: "강제 종료 크래시 복구 검증",
        messages: [{ author: "ops", content: "운영 DB 장애 대응" }],
      })
      .expect(201);

    const runId = ingested.body.run.id as string;
    const payloadHash = ingested.body.run.payloadHash as string;
    const runsRepo = app1.app.get(RunsRepository);
    const outboxRepo = app1.app.get(OutboxRepository);

    runsRepo.decideApproval({
      runId,
      decision: "approved",
      actor: "owner@opsgate.local",
      expectedHash: payloadHash,
    });
    runsRepo.update(runId, {
      published: {
        notionUrl: "https://notion.so/mock/already-created",
        jiraKeys: [],
        jiraUrls: [],
        inFlightStep: {
          target: "jira",
          itemIndex: 0,
          startedAt: new Date().toISOString(),
        },
      },
    });
    const { job } = outboxRepo.enqueue({
      projectId: "proj_default",
      idempotencyKey: `publish:proj_default:${runId}:${payloadHash}`,
      target: "publish",
      payload: { runId, payloadHash },
    });

    await app1.close();

    // 2. Restart app2 -> onModuleInit MUST immediately flag run as `publish_uncertain` + DLQ!
    const app2 = await createTestApp(
      { OPSGATE_DB_PATH: dbPath },
      { llm: createTwoItemLlm(), tracker: countingTracker },
    );
    contexts.push(app2);

    const afterRestart = await request(app2.app.getHttpServer())
      .get(`/api/runs/${runId}`)
      .set("Cookie", app2.ownerCookie)
      .expect(200);
    expect(afterRestart.body.run.status).toBe("publish_uncertain");

    const errorLogs = app2.app.get(ErrorLogsRepository).list("proj_default");
    expect(errorLogs.some((e) => e.errorCode === "PUBLISH_OUTCOME_UNCERTAIN" && e.runId === runId)).toBe(true);

    // OutboxWorker auto-tick MUST create 0 tickets!
    await app2.app.get(OutboxWorker).processDueJobs();
    expect(remoteCreated).toEqual([]);

    // 3. Human verifies Jira has 0 tickets and explicitly clicks Outbox manual retry -> clears inFlightStep & publishes cleanly!
    await request(app2.app.getHttpServer())
      .post(`/api/outbox/${job.id}/retry`)
      .set("Cookie", app2.ownerCookie)
      .expect(201);

    const afterManualRetry = await request(app2.app.getHttpServer())
      .get(`/api/runs/${runId}`)
      .set("Cookie", app2.ownerCookie)
      .expect(200);
    expect(afterManualRetry.body.run.status).toBe("published");
    expect(afterManualRetry.body.run.published.jiraKeys).toEqual(["OPS-101", "OPS-102"]);
    expect(remoteCreated).toEqual(["OPS-101", "OPS-102"]);
  });

  it("rejects manual Outbox retry with 409 PUBLISH_ALREADY_IN_PROGRESS while a publish is actively running", async () => {
    let notifyInFlight!: () => void;
    let releaseJira!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      notifyInFlight = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseJira = resolve;
    });

    const slowTracker: TrackerAdapter = {
      name: "gated-jira",
      isLive: false,
      async createTicket(): Promise<CreatedTicket> {
        notifyInFlight();
        await gate;
        return { key: "OPS-901", url: "https://example.atlassian.net/browse/OPS-901" };
      },
    };

    const ctx = await createTestApp({}, { tracker: slowTracker });
    contexts.push(ctx);

    const ingested = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        title: "동시 재시도 409 가드 검증",
        messages: [{ author: "ops", content: "결제 점검" }],
      })
      .expect(201);

    const runId = ingested.body.run.id as string;
    const payloadHash = ingested.body.run.payloadHash as string;

    const approvePromise = request(ctx.app.getHttpServer())
      .post(`/api/runs/${runId}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "approved", expectedHash: payloadHash })
      .then((res) => res);

    await inFlight;

    const outboxJob = ctx.app.get(OutboxRepository).findByIdempotencyKey(`publish:proj_default:${runId}:${payloadHash}`);
    expect(outboxJob).not.toBeNull();

    // Attempt manual retry while publish is actively in-flight -> MUST return 409!
    const retryRes = await request(ctx.app.getHttpServer())
      .post(`/api/outbox/${outboxJob!.id}/retry`)
      .set("Cookie", ctx.ownerCookie)
      .expect(409);
    expect(retryRes.body.code).toBe("PUBLISH_ALREADY_IN_PROGRESS");

    releaseJira();
    const approveRes = await approvePromise;
    expect(approveRes.status).toBe(201);
    expect(approveRes.body.run.status).toBe("published");
  });
});
