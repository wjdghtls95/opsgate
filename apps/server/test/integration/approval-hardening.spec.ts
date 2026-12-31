import { sign } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { computePublishHash } from "../../src/common/utils/publish-hash.util.js";
import { loadConfig } from "../../src/config/config.loader.js";
import { ConfigService } from "../../src/config/config.service.js";
import { OutboxRepository } from "../../src/database/repositories/outbox.repository.js";
import { RunsRepository } from "../../src/database/repositories/runs.repository.js";
import { LATEST_SCHEMA_VERSION, SqliteClientService } from "../../src/database/sqlite-client.service.js";
import { OpsGateOrchestrator } from "../../src/modules/agents/orchestrator.service.js";
import { OutboxWorker } from "../../src/modules/outbox/outbox.worker.js";
import { createTestApp, extractCookieHeader } from "../helpers/test-app.factory.js";

describe("Integration: Part A Approval Hardening, Migrations & Self-Approval Policy", () => {
  it("migrates a legacy v0 SQLite DB with VACUUM INTO backup, recomputes awaiting/held hashes only, and refuses newer DB versions", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "opsgate-mig-"));
    const dbPath = join(tempDir, "legacy.sqlite");

    try {
      // Seed a legacy v0 DB (user_version=0, missing v1 columns)
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
          discord_channel_id TEXT, notion_database_id TEXT, jira_project_key TEXT, repo_url TEXT, created_at TEXT NOT NULL
        );
        CREATE TABLE users (
          id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL,
          password_hash TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE runs (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL, source TEXT NOT NULL, channel_id TEXT NOT NULL,
          thread_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, payload_hash TEXT NOT NULL,
          dedupe_key TEXT, triage_json TEXT, analysis_json TEXT, published_json TEXT,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE approvals (
          id TEXT PRIMARY KEY, run_id TEXT NOT NULL, payload_hash TEXT NOT NULL, status TEXT NOT NULL,
          actor TEXT, reason TEXT, decided_at TEXT, created_at TEXT NOT NULL
        );
      `);

      const now = "2026-01-01T00:00:00.000Z";
      legacy
        .prepare("INSERT INTO projects (id, slug, name, description, jira_project_key, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run("proj_default", "default", "기본", "", "LEG", now);

      const sampleAnalysis = {
        background: "레거시 분석 요약",
        decisions: ["결정 1"],
        risks: ["리스크 1"],
        actionItems: [{ title: "티켓 1", description: "설명", priority: "High", ownerRole: "BE" }],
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
        maskedInputPreview: "요약",
      };

      const insertRun = legacy.prepare(
        `INSERT INTO runs (id, project_id, source, channel_id, thread_id, title, status, payload_hash, analysis_json, created_at, updated_at)
         VALUES (?, 'proj_default', 'admin', 'c', 't', ?, ?, ?, ?, ?, ?)`,
      );
      const insertApproval = legacy.prepare(
        "INSERT INTO approvals (id, run_id, payload_hash, status, created_at) VALUES (?, ?, ?, ?, ?)",
      );

      insertRun.run("run_await", "대기 건", "awaiting_approval", "oldhash000000001", JSON.stringify(sampleAnalysis), now, now);
      insertApproval.run("apr_await", "run_await", "oldhash000000001", "pending", now);

      insertRun.run("run_held", "보류 건", "held", "oldhash000000002", JSON.stringify(sampleAnalysis), now, now);
      insertApproval.run("apr_held", "run_held", "oldhash000000002", "held", now);

      insertRun.run("run_done", "이미 승인됨", "approved", "oldhash000000003", JSON.stringify(sampleAnalysis), now, now);
      insertApproval.run("apr_done", "run_done", "oldhash000000003", "approved", now);
      legacy.close();

      // Open via SqliteClientService -> triggers backup + v1 migration
      const configService = new ConfigService(
        loadConfig({ NODE_ENV: "test", OPSGATE_DB_PATH: dbPath, NOTION_DATABASE_ID: "44774647e43e8132a273c294c4b9a382" }),
      );
      const sqlite = new SqliteClientService(configService);

      try {
        expect(sqlite.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);

        // Pre-migration backup file must exist
        const backups = readdirSync(tempDir).filter((name) => name.includes(".bak-v0-"));
        expect(backups.length).toBe(1);

        const expectedTargets = { notionDatabaseId: "44774647e43e8132a273c294c4b9a382", jiraProjectKey: "LEG" };
        const expectedAwaitHash = computePublishHash({
          title: "대기 건",
          analysis: sampleAnalysis as never,
          publishTargets: expectedTargets,
        });
        const expectedHeldHash = computePublishHash({
          title: "보류 건",
          analysis: sampleAnalysis as never,
          publishTargets: expectedTargets,
        });

        const awaitRun = sqlite.db.prepare("SELECT payload_hash, publish_targets_json FROM runs WHERE id = 'run_await'").get() as {
          payload_hash: string;
          publish_targets_json: string;
        };
        const awaitLedger = sqlite.db.prepare("SELECT payload_hash FROM approvals WHERE id = 'apr_await'").get() as {
          payload_hash: string;
        };
        expect(awaitRun.payload_hash).toBe(expectedAwaitHash);
        expect(awaitLedger.payload_hash).toBe(expectedAwaitHash);
        expect(JSON.parse(awaitRun.publish_targets_json)).toEqual(expectedTargets);

        const heldRun = sqlite.db.prepare("SELECT payload_hash FROM runs WHERE id = 'run_held'").get() as {
          payload_hash: string;
        };
        const heldLedger = sqlite.db.prepare("SELECT payload_hash FROM approvals WHERE id = 'apr_held'").get() as {
          payload_hash: string;
        };
        expect(heldRun.payload_hash).toBe(expectedHeldHash);
        expect(heldLedger.payload_hash).toBe(expectedHeldHash);

        // Already-approved run MUST remain untouched
        const doneRun = sqlite.db.prepare("SELECT payload_hash FROM runs WHERE id = 'run_done'").get() as {
          payload_hash: string;
        };
        expect(doneRun.payload_hash).toBe("oldhash000000003");

        // Downgrade protection: simulate DB created by a newer OpsGate release
        sqlite.db.exec("PRAGMA user_version = 99;");
      } finally {
        sqlite.close();
      }

      expect(() => new SqliteClientService(configService)).toThrow(/newer than this OpsGate build/);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("requires expectedHash, freezes publishTargets, blocks unapproved publish jobs, and rolls back approval if outbox enqueue throws", async () => {
    const ctx = await createTestApp({
      OPSGATE_ALLOW_SELF_APPROVAL: "true",
      NOTION_DATABASE_ID: "44774647e43e8132a273c294c4b9a382",
      JIRA_PROJECT_KEY: "ORIG",
    });

    try {
      const worker = ctx.app.get(OutboxWorker);
      const outboxRepo = ctx.app.get(OutboxRepository);
      const runsRepo = ctx.app.get(RunsRepository);
      const orchestrator = ctx.app.get(OpsGateOrchestrator);
      const sqlite = ctx.app.get(SqliteClientService);

      const ingested = await request(ctx.app.getHttpServer())
        .post("/api/runs/ingest")
        .set("Cookie", ctx.ownerCookie)
        .send({
          projectId: "proj_default",
          title: "승인 해시 및 타겟 스냅샷 검증",
          messages: [{ author: "ops", content: "결제 장애 대응 티켓 생성 요청" }],
        })
        .expect(201);

      const runId = ingested.body.run.id as string;
      const hash = ingested.body.run.payloadHash as string;
      expect(ingested.body.run.publishTargets).toEqual({
        notionDatabaseId: "44774647e43e8132a273c294c4b9a382",
        jiraProjectKey: "ORIG",
      });

      // 1) Missing expectedHash -> 400 Bad Request
      await request(ctx.app.getHttpServer())
        .post(`/api/runs/${runId}/approve`)
        .set("Cookie", ctx.ownerCookie)
        .send({ decision: "approved" })
        .expect(400);

      // 2) Manually enqueued publish job for UNAPPROVED run -> OutboxWorker MUST block publish!
      const docsBefore = ctx.docsAdapter.callCount;
      outboxRepo.enqueue({
        projectId: "proj_default",
        idempotencyKey: `forged-publish:${runId}`,
        target: "publish",
        payload: { runId, payloadHash: hash },
      });
      await worker.processDueJobs(new Date().toISOString());
      expect(ctx.docsAdapter.callCount).toBe(docsBefore);

      // 3) Atomic transaction rollback: if outbox.enqueue throws during commitApprovalDecision, ledger stays 'pending'!
      const enqueueSpy = vi.spyOn(outboxRepo, "enqueue").mockImplementationOnce(() => {
        throw new Error("Simulated disk full during outbox enqueue");
      });
      expect(() =>
        orchestrator.commitApprovalDecision(
          runId,
          { label: ctx.bootstrapEmail, userId: ingested.body.run.requestedBy as string },
          { decision: "approved", expectedHash: hash },
        ),
      ).toThrow(/Simulated disk full/);
      enqueueSpy.mockRestore();

      const afterRollback = runsRepo.findById(runId)!;
      expect(afterRollback.status).toBe("awaiting_approval");
      expect(afterRollback.approval?.status).toBe("pending");

      // 4) Mutate project jira_project_key AFTER ingest -> approval still publishes to snapshotted 'ORIG'!
      sqlite.db.prepare("UPDATE projects SET jira_project_key = 'CHANGED' WHERE id = 'proj_default'").run();

      const approved = await request(ctx.app.getHttpServer())
        .post(`/api/runs/${runId}/approve`)
        .set("Cookie", ctx.ownerCookie)
        .send({ decision: "approved", expectedHash: hash })
        .expect(201);

      expect(approved.body.run.status).toBe("published");
      expect(approved.body.run.approval.selfApproved).toBe(true);
      expect(approved.body.run.published.jiraKeys[0]).toMatch(/^ORIG-/);
    } finally {
      await ctx.close();
    }
  });

  it("blocks self-approval by default (403), allows requester to hold/reject, blocks legacy null requested_by, and enforces Discord linked approver RBAC", async () => {
    const ctx = await createTestApp({
      OPSGATE_ALLOW_SELF_APPROVAL: "false",
      DISCORD_APPROVER_IDS: "111111111111111111,222222222222222222",
    });

    try {
      const sqlite = ctx.app.get(SqliteClientService);

      // Create second approver account and link Discord ID
      const approverRes = await request(ctx.app.getHttpServer())
        .post("/api/users")
        .set("Cookie", ctx.ownerCookie)
        .send({
          email: "approver2@opsgate.local",
          name: "Second Approver",
          password: "ApproverPass!2026Strong",
          role: "approver",
        })
        .expect(201);
      const approverId = approverRes.body.user.id as string;

      await request(ctx.app.getHttpServer())
        .patch(`/api/users/${approverId}/discord`)
        .set("Cookie", ctx.ownerCookie)
        .send({ discordUserId: "222222222222222222" })
        .expect(200);

      const approverLogin = await request(ctx.app.getHttpServer())
        .post("/api/auth/login")
        .send({ email: "approver2@opsgate.local", password: "ApproverPass!2026Strong" })
        .expect(201);
      const approverCookie = extractCookieHeader(approverLogin);

      // Owner ingests a run
      const ingested = await request(ctx.app.getHttpServer())
        .post("/api/runs/ingest")
        .set("Cookie", ctx.ownerCookie)
        .send({
          projectId: "proj_default",
          title: "자기 승인 차단 검증",
          messages: [{ author: "ops", content: "결제 웹훅 재시도 변경 요청" }],
        })
        .expect(201);

      const runId = ingested.body.run.id as string;
      const hash = ingested.body.run.payloadHash as string;

      // 1) Owner CANNOT self-approve when OPSGATE_ALLOW_SELF_APPROVAL=false -> 403
      await request(ctx.app.getHttpServer())
        .post(`/api/runs/${runId}/approve`)
        .set("Cookie", ctx.ownerCookie)
        .send({ decision: "approved", expectedHash: hash })
        .expect(403);

      // 2) Requester CAN still hold their own run
      const held = await request(ctx.app.getHttpServer())
        .post(`/api/runs/${runId}/approve`)
        .set("Cookie", ctx.ownerCookie)
        .send({ decision: "held", expectedHash: hash, reason: "추가 검토" })
        .expect(201);
      expect(held.body.run.status).toBe("held");

      // 3) Unlinked Discord approver (111...) blocked immediately in Discord reply (F6 sync response!)
      const unlinkedDiscordBody = JSON.stringify({
        type: 3,
        member: { user: { id: "111111111111111111", username: "unlinked" } },
        data: { custom_id: `opsgate:approved:${runId}:${hash}` },
      });
      const ts1 = String(Math.floor(Date.now() / 1000));
      const sig1 = sign(null, Buffer.from(ts1 + unlinkedDiscordBody, "utf8"), ctx.discordPrivateKey).toString("hex");
      const unlinkedRes = await request(ctx.app.getHttpServer())
        .post("/webhooks/discord")
        .set("Content-Type", "application/json")
        .set("x-signature-ed25519", sig1)
        .set("x-signature-timestamp", ts1)
        .send(unlinkedDiscordBody)
        .expect(200);
      expect(unlinkedRes.body.data.content).toContain("OpsGate 계정에 연결된 승인자만");

      // 4) Second approver approves via HTTP -> succeeds with selfApproved=false
      const approved = await request(ctx.app.getHttpServer())
        .post(`/api/runs/${runId}/approve`)
        .set("Cookie", approverCookie)
        .send({ decision: "approved", expectedHash: hash })
        .expect(201);

      expect(approved.body.run.status).toBe("published");
      expect(approved.body.run.approval.selfApproved).toBe(false);
      expect(approved.body.run.approval.actorId).toBe(approverId);

      // 5) Legacy run with NULL requested_by is blocked under false mode -> 409
      const legacyIngested = await request(ctx.app.getHttpServer())
        .post("/api/runs/ingest")
        .set("Cookie", ctx.ownerCookie)
        .send({
          projectId: "proj_default",
          title: "요청자 미상 구버전 건",
          messages: [{ author: "ops", content: "보안 정책 확인 요청" }],
        })
        .expect(201);
      const legacyRunId = legacyIngested.body.run.id as string;
      const legacyHash = legacyIngested.body.run.payloadHash as string;
      sqlite.db.prepare("UPDATE runs SET requested_by = NULL WHERE id = ?").run(legacyRunId);

      await request(ctx.app.getHttpServer())
        .post(`/api/runs/${legacyRunId}/approve`)
        .set("Cookie", approverCookie)
        .send({ decision: "approved", expectedHash: legacyHash })
        .expect(409);
    } finally {
      await ctx.close();
    }
  });

  it("keeps transaction() rollback intact after a failed BEGIN IMMEDIATE and blocks live publish when approved snapshot target was null", async () => {
    const ctx = await createTestApp({ OPSGATE_ALLOW_SELF_APPROVAL: "true" });

    try {
      const sqlite = ctx.app.get(SqliteClientService);

      // 1) Simulate BEGIN IMMEDIATE throwing SQLITE_BUSY once -> subsequent transaction() must still roll back cleanly
      const execSpy = vi.spyOn(sqlite.db, "exec").mockImplementationOnce(() => {
        throw new Error("SQLITE_BUSY: database is locked");
      });
      expect(() => sqlite.transaction(() => "never")).toThrow(/SQLITE_BUSY/);
      execSpy.mockRestore();

      const beforeCount = (
        sqlite.db.prepare("SELECT COUNT(*) as cnt FROM projects").get() as { cnt: number }
      ).cnt;

      expect(() =>
        sqlite.transaction(() => {
          sqlite.db
            .prepare("INSERT INTO projects (id, slug, name, description, created_at) VALUES ('proj_tmp', 'tmp', 'tmp', '', '2026-01-01T00:00:00.000Z')")
            .run();
          throw new Error("Force rollback after recovered BEGIN");
        }),
      ).toThrow(/Force rollback/);

      const afterCount = (
        sqlite.db.prepare("SELECT COUNT(*) as cnt FROM projects").get() as { cnt: number }
      ).cnt;
      expect(afterCount).toBe(beforeCount);

      // 2) Approved snapshot with jiraProjectKey=null must fail closed with 409 if tracker adapter is live
      const ingested = await request(ctx.app.getHttpServer())
        .post("/api/runs/ingest")
        .set("Cookie", ctx.ownerCookie)
        .send({
          projectId: "proj_default",
          title: "스냅샷 미설정 타겟 실연동 차단 검증",
          messages: [{ author: "ops", content: "결제 알림 장애 점검" }],
        })
        .expect(201);

      const runId = ingested.body.run.id as string;
      const hash = ingested.body.run.payloadHash as string;
      expect(ingested.body.run.publishTargets.jiraProjectKey).toBeNull();

      // Flip tracker adapter to live after approval snapshot was already captured as null
      const originalIsLive = ctx.trackerAdapter.isLive;
      Object.defineProperty(ctx.trackerAdapter, "isLive", { value: true, configurable: true });
      try {
        await request(ctx.app.getHttpServer())
          .post(`/api/runs/${runId}/approve`)
          .set("Cookie", ctx.ownerCookie)
          .send({ decision: "approved", expectedHash: hash })
          .expect(409);
      } finally {
        Object.defineProperty(ctx.trackerAdapter, "isLive", { value: originalIsLive, configurable: true });
      }
    } finally {
      await ctx.close();
    }
  });
});
