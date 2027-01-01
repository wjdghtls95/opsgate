import { createHmac } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/config.loader.js";
import { ConfigService } from "../../src/config/config.service.js";
import { LATEST_SCHEMA_VERSION, SqliteClientService } from "../../src/database/sqlite-client.service.js";
import { createTestApp, extractCookieHeader, type TestAppContext } from "../helpers/test-app.factory.js";

const ALERT_SECRET = "opsgate-test-alert-webhook-secret-9988";

function signRawBody(rawBody: string, secret: string): string {
  const hex = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return `sha256=${hex}`;
}

describe("Integration: Part C Ops Links, DB v3 Migration & Alert Webhook", () => {
  describe("DB v2 -> v3 migration with pre-migration backup", () => {
    it("backs up existing v2 DB and adds projects.ops_links_json while preserving rows", () => {
      const tempDir = mkdtempSync(join(tmpdir(), "opsgate-v3-mig-"));
      const dbPath = join(tempDir, "opsgate.sqlite");

      try {
        // Seed a v2 DB (has v1+v2 tables/columns, missing v3 ops_links_json)
        const rawDb = new DatabaseSync(dbPath);
        rawDb.exec(`
          CREATE TABLE projects (
            id TEXT PRIMARY KEY,
            slug TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            discord_channel_id TEXT,
            notion_database_id TEXT,
            jira_project_key TEXT,
            repo_url TEXT,
            created_at TEXT NOT NULL
          );
          CREATE TABLE users (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            role TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            discord_user_id TEXT,
            created_at TEXT NOT NULL
          );
          CREATE TABLE pricing_rules (
            id TEXT PRIMARY KEY,
            category TEXT NOT NULL,
            label TEXT NOT NULL,
            effort_hours_min REAL NOT NULL,
            effort_hours_max REAL NOT NULL,
            monthly_cost_krw_min INTEGER NOT NULL,
            monthly_cost_krw_max INTEGER NOT NULL,
            note TEXT NOT NULL
          );
          INSERT INTO projects (id, slug, name, description, created_at)
          VALUES ('proj_legacy', 'legacy-svc', 'Legacy Service', 'v2 project', '2026-01-01T00:00:00.000Z');
          INSERT INTO users (id, email, name, role, password_hash, created_at)
          VALUES ('usr_1', 'owner@example.com', 'Owner', 'owner', 'hash', '2026-01-01T00:00:00.000Z');
          PRAGMA user_version = 2;
        `);
        rawDb.close();

        const config = loadConfig({ NODE_ENV: "test", OPSGATE_DB_PATH: dbPath });
        const sqlite = new SqliteClientService(new ConfigService(config));
        try {
          expect(sqlite.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
          const cols = sqlite.db.prepare("PRAGMA table_info(projects)").all() as Array<{ name: string }>;
          expect(cols.some((c) => c.name === "ops_links_json")).toBe(true);

          const legacyRow = sqlite.db
            .prepare("SELECT slug, ops_links_json FROM projects WHERE id = 'proj_legacy'")
            .get() as { slug: string; ops_links_json: string | null } | undefined;
          expect(legacyRow).toEqual({ slug: "legacy-svc", ops_links_json: null });

          const files = readdirSync(tempDir);
          expect(files.some((f) => f.startsWith("opsgate.sqlite.bak-v2-"))).toBe(true);
        } finally {
          sqlite.close();
        }
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe("Fail-closed when OPSGATE_ALERT_WEBHOOK_SECRET is unset or shorter than 16 chars", () => {
    it("rejects /webhooks/alerts with 503 when unset", async () => {
      const ctx = await createTestApp({ OPSGATE_ALERT_WEBHOOK_SECRET: "" });
      try {
        const res = await request(ctx.app.getHttpServer())
          .post("/webhooks/alerts")
          .send({
            title: "Unauthenticated alert",
            summary: "Should never pass without configured secret",
          });

        expect(res.status).toBe(503);
      } finally {
        await ctx.close();
      }
    });

    it("rejects /webhooks/alerts with 503 when secret is shorter than 16 characters", async () => {
      const ctx = await createTestApp({ OPSGATE_ALERT_WEBHOOK_SECRET: "short-15-chars!" });
      try {
        const res = await request(ctx.app.getHttpServer())
          .post("/webhooks/alerts")
          .set("Authorization", "Bearer short-15-chars!")
          .send({
            title: "Short secret alert",
            summary: "Must be blocked fail-closed",
          });

        expect(res.status).toBe(503);
      } finally {
        await ctx.close();
      }
    });
  });

  describe("Project Ops Links RBAC/SSRF + Alert Webhook End-to-End", () => {
    let ctx: TestAppContext;
    let devCookie: string;
    let approverCookie: string;
    let viewerCookie: string;
    let paymentsProjectId: string;

    beforeAll(async () => {
      ctx = await createTestApp({
        OPSGATE_ALERT_WEBHOOK_SECRET: ALERT_SECRET,
      });
      const server = ctx.app.getHttpServer();

      // Create developer, approver, viewer users
      for (const [email, role, name] of [
        ["dev@opsgate.local", "developer", "Dev User"],
        ["approver@opsgate.local", "approver", "Approver User"],
        ["viewer@opsgate.local", "viewer", "Viewer User"],
      ] as const) {
        const created = await request(server)
          .post("/api/users")
          .set("Cookie", ctx.ownerCookie)
          .send({ email, name, role, password: "UserPass!2026Strong" });
        expect(created.status).toBe(201);
      }

      const loginAs = async (email: string) => {
        const res = await request(server)
          .post("/api/auth/login")
          .send({ email, password: "UserPass!2026Strong" });
        expect(res.status).toBe(201);
        return extractCookieHeader(res);
      };

      devCookie = await loginAs("dev@opsgate.local");
      approverCookie = await loginAs("approver@opsgate.local");
      viewerCookie = await loginAs("viewer@opsgate.local");

      const projRes = await request(server)
        .post("/api/projects")
        .set("Cookie", ctx.ownerCookie)
        .send({
          slug: "payments-api",
          name: "결제 API",
          description: "결제 및 정산 백엔드",
          opsLinks: {
            grafanaUrl: "https://grafana.example.com/d/payments",
          },
        });
      expect(projRes.status).toBe(201);
      paymentsProjectId = projRes.body.project.id as string;
      expect(projRes.body.project.opsLinks).toEqual({
        grafanaUrl: "https://grafana.example.com/d/payments",
      });
    });

    afterAll(async () => {
      await ctx?.close();
    });

    it("enforces RBAC (owner/developer allowed, approver/viewer 403), SSRF guard, and partial-merge/clear", async () => {
      const server = ctx.app.getHttpServer();

      // approver & viewer are forbidden
      const approverRes = await request(server)
        .patch(`/api/projects/${paymentsProjectId}/ops-links`)
        .set("Cookie", approverCookie)
        .send({ logsUrl: "https://logs.example.com/payments" });
      expect(approverRes.status).toBe(403);

      const viewerRes = await request(server)
        .patch(`/api/projects/${paymentsProjectId}/ops-links`)
        .set("Cookie", viewerCookie)
        .send({ logsUrl: "https://logs.example.com/payments" });
      expect(viewerRes.status).toBe(403);

      // SSRF / dangerous schemes blocked for developer & owner
      for (const badUrl of [
        "javascript:alert(1)",
        "http://127.0.0.1:3000/admin",
        "http://169.254.169.254/latest/meta-data",
        "http://10.0.0.15/internal",
      ]) {
        const blocked = await request(server)
          .patch(`/api/projects/${paymentsProjectId}/ops-links`)
          .set("Cookie", devCookie)
          .send({ infraUrl: badUrl });
        expect(blocked.status, `Expected SSRF 400 for ${badUrl}`).toBe(400);
      }

      // Developer adds infraUrl & costUrl without wiping existing grafanaUrl
      const patch1 = await request(server)
        .patch(`/api/projects/${paymentsProjectId}/ops-links`)
        .set("Cookie", devCookie)
        .send({
          infraUrl: "https://infra.example.com/projects/payments-api",
          costUrl: "https://cost.example.com/payments",
        });
      expect(patch1.status).toBe(200);
      expect(patch1.body.project.opsLinks).toEqual({
        grafanaUrl: "https://grafana.example.com/d/payments",
        infraUrl: "https://infra.example.com/projects/payments-api",
        costUrl: "https://cost.example.com/payments",
      });

      // Explicit null clears grafanaUrl while keeping other links intact
      const patch2 = await request(server)
        .patch(`/api/projects/${paymentsProjectId}/ops-links`)
        .set("Cookie", devCookie)
        .send({ grafanaUrl: null });
      expect(patch2.status).toBe(200);
      expect(patch2.body.project.opsLinks).toEqual({
        infraUrl: "https://infra.example.com/projects/payments-api",
        costUrl: "https://cost.example.com/payments",
      });
    });

    it("enforces Bearer, header secret, and HMAC-SHA256 authentication strictly", async () => {
      const server = ctx.app.getHttpServer();
      const payload = {
        source: "infra-radar",
        projectSlug: "payments-api",
        alertId: "auth-check-01",
        severity: "high",
        title: "미관리 EC2 인스턴스 과금 누수 감지",
        summary: "Terraform 상태에 없는 EC2 1대(월 $148)가 14일째 실행 중입니다.",
      };

      // Missing auth -> 401
      const noAuth = await request(server).post("/webhooks/alerts").send(payload);
      expect(noAuth.status).toBe(401);

      // Wrong Bearer -> 401
      const wrongBearer = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", "Bearer wrong-secret")
        .send(payload);
      expect(wrongBearer.status).toBe(401);

      // Invalid HMAC signature must fail even if valid Bearer is also sent
      const badHmac = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .set("X-OpsGate-Signature", "sha256=" + "0".repeat(64))
        .send(payload);
      expect(badHmac.status).toBe(401);

      // Valid HMAC signature succeeds
      const rawJson = JSON.stringify(payload);
      const hmacOk = await request(server)
        .post("/webhooks/alerts")
        .set("Content-Type", "application/json")
        .set("X-OpsGate-Signature", signRawBody(rawJson, ALERT_SECRET))
        .send(rawJson);
      expect(hmacOk.status).toBe(200);
      expect(hmacOk.body.accepted).toBe(true);
      expect(hmacOk.body.deduplicated).toBe(false);
      expect(hmacOk.body.projectId).toBe(paymentsProjectId);
      expect(hmacOk.body.status).toBe("awaiting_approval");

      // Replaying same alertId with X-OpsGate-Webhook-Secret deduplicates to same runId
      const replay = await request(server)
        .post("/webhooks/alerts")
        .set("X-OpsGate-Webhook-Secret", ALERT_SECRET)
        .send(payload);
      expect(replay.status).toBe(200);
      expect(replay.body.deduplicated).toBe(true);
      expect(replay.body.runId).toBe(hmacOk.body.runId);
    });

    it("processes Alertmanager firing payload with PII masking, internal URL stripping, dedupe, and skips resolved-only", async () => {
      const server = ctx.app.getHttpServer();

      // Resolved-only payload is skipped without creating a run
      const resolvedOnly = await request(server)
        .post("/webhooks/alerts?project=payments-api")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send({
          receiver: "opsgate",
          status: "resolved",
          alerts: [
            {
              status: "resolved",
              labels: { alertname: "HighLatency", severity: "warning" },
              annotations: { summary: "복구됨" },
            },
          ],
        });
      expect(resolvedOnly.status).toBe(200);
      expect(resolvedOnly.body).toMatchObject({
        accepted: true,
        skipped: true,
        reason: "no_firing_alerts",
        firedCount: 0,
      });

      // Firing payload with PII in annotations + internal localhost generatorURL
      const fakePhone = ["010", "9999", "8888"].join("-");
      const fakeEmail = "ops-lead@example.com";
      const fakeToken = ["sk", "ant", "fixture1234567890abcdef"].join("-");

      const alertmanagerPayload = {
        receiver: "opsgate-prod",
        status: "firing",
        groupKey: "{}:{alertname=\"PaymentApi5xxSpike\"}",
        commonLabels: {
          alertname: "PaymentApi5xxSpike",
          severity: "critical",
          project: "payments-api",
        },
        alerts: [
          {
            status: "firing",
            fingerprint: "fp_5xx_spike_001",
            labels: {
              alertname: "PaymentApi5xxSpike",
              severity: "critical",
              service: "payments-api",
            },
            annotations: {
              summary: `결제 API 5xx 급증 — 담당자 ${fakePhone} (${fakeEmail}) 확인 필요`,
              description: `에러율 14.2%, 토큰 ${fakeToken} 노출 의심`,
            },
            generatorURL: "http://localhost:9090/graph?g0.expr=up",
            startsAt: "2027-01-01T12:00:00Z",
          },
        ],
      };

      const first = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send(alertmanagerPayload);
      expect(first.status).toBe(200);
      expect(first.body.accepted).toBe(true);
      expect(first.body.deduplicated).toBe(false);
      expect(first.body.projectId).toBe(paymentsProjectId);
      expect(first.body.status).toBe("awaiting_approval");

      // Replay deduplicates cleanly
      const second = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send(alertmanagerPayload);
      expect(second.status).toBe(200);
      expect(second.body.deduplicated).toBe(true);
      expect(second.body.runId).toBe(first.body.runId);

      // Verify PII/secrets masked and internal localhost generatorURL stripped in stored run
      const runsRes = await request(server)
        .get(`/api/runs?projectId=${paymentsProjectId}`)
        .set("Cookie", ctx.ownerCookie);
      expect(runsRes.status).toBe(200);

      const createdRun = (runsRes.body.runs as Array<{ id: string; title: string; analysis?: { maskedInputPreview?: string } }>).find(
        (r) => r.id === first.body.runId,
      );
      expect(createdRun).toBeDefined();
      const preview = createdRun?.analysis?.maskedInputPreview ?? "";
      expect(preview).not.toContain(fakePhone);
      expect(preview).not.toContain(fakeEmail);
      expect(preview).not.toContain(fakeToken);
      expect(preview).not.toContain("localhost:9090");
      expect(preview).toContain("[MASKED_PHONE]");
      expect(preview).toContain("[MASKED_EMAIL]");
    });

    it("fails closed with 404 when explicit project slug does not exist", async () => {
      const res = await request(ctx.app.getHttpServer())
        .post("/webhooks/alerts?project=nonexistent-service")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send({
          title: "Unknown project alert",
          summary: "Must not silently fall back to proj_default",
        });

      expect(res.status).toBe(404);
    });

    it("reopens recurring incidents after cooldown (generic) and on new startsAt (Alertmanager)", async () => {
      const server = ctx.app.getHttpServer();
      const sqlite = ctx.app.get(SqliteClientService);

      // 1) Generic alert without alertId -> publish -> immediate replay stays deduped (1h cooldown)
      const recurringPayload = {
        source: "cost-guard",
        projectSlug: "payments-api",
        severity: "high",
        title: "NAT Gateway 유휴 과금 급증",
        summary: "NAT Gateway가 트래픽 없이 7일째 과금되고 있습니다.",
      };

      const gen1 = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send(recurringPayload);
      expect(gen1.status).toBe(200);
      expect(gen1.body.deduplicated).toBe(false);
      const firstRunId = gen1.body.runId as string;

      // Mark run1 as published just now -> immediate replay must still deduplicate within 1h cooldown
      sqlite.db
        .prepare("UPDATE runs SET status = 'published' WHERE id = ?")
        .run(firstRunId);

      const withinCooldown = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send(recurringPayload);
      expect(withinCooldown.status).toBe(200);
      expect(withinCooldown.body.deduplicated).toBe(true);
      expect(withinCooldown.body.runId).toBe(firstRunId);

      // Backdate run1 to 7 months ago -> recurrence MUST create a brand-new run
      const sevenMonthsAgo = new Date(Date.now() - 210 * 24 * 60 * 60 * 1000).toISOString();
      sqlite.db
        .prepare("UPDATE runs SET created_at = ?, updated_at = ? WHERE id = ?")
        .run(sevenMonthsAgo, sevenMonthsAgo, firstRunId);

      const reopened = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send(recurringPayload);
      expect(reopened.status).toBe(200);
      expect(reopened.body.deduplicated).toBe(false);
      expect(reopened.body.runId).not.toBe(firstRunId);

      // Subsequent replay while reopened run is active deduplicates to the NEW run
      const replayAfterReopen = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send(recurringPayload);
      expect(replayAfterReopen.status).toBe(200);
      expect(replayAfterReopen.body.deduplicated).toBe(true);
      expect(replayAfterReopen.body.runId).toBe(reopened.body.runId);

      // 2) Alertmanager firing -> resolved -> new firing with different startsAt creates a NEW run
      const makeAm = (startsAt: string) => ({
        receiver: "opsgate",
        status: "firing",
        groupKey: "{}:{alertname=\"DiskFull\"}",
        commonLabels: { alertname: "DiskFull", severity: "critical", project: "payments-api" },
        alerts: [
          {
            status: "firing",
            fingerprint: "fp_disk_full",
            labels: { alertname: "DiskFull", severity: "critical" },
            annotations: { summary: "디스크 사용률 95%" },
            startsAt,
          },
        ],
      });

      const am1 = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send(makeAm("2027-01-01T10:00:00Z"));
      expect(am1.status).toBe(200);
      expect(am1.body.deduplicated).toBe(false);

      // Even after am1 is published and 4 hours pass (Alertmanager default repeat_interval=4h),
      // repeating the SAME outage (same fingerprint + same startsAt) MUST stay deduplicated!
      const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
      sqlite.db
        .prepare("UPDATE runs SET status = 'published', created_at = ?, updated_at = ? WHERE id = ?")
        .run(fourHoursAgo, fourHoursAgo, am1.body.runId as string);

      const amRepeatSameOutage = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send(makeAm("2027-01-01T10:00:00Z"));
      expect(amRepeatSameOutage.status).toBe(200);
      expect(amRepeatSameOutage.body.deduplicated).toBe(true);
      expect(amRepeatSameOutage.body.runId).toBe(am1.body.runId);

      // A genuine recurrence with a NEW startsAt opens a new run
      const am2NewOutage = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send(makeAm("2027-01-01T14:30:00Z"));
      expect(am2NewOutage.status).toBe(200);
      expect(am2NewOutage.body.deduplicated).toBe(false);
      expect(am2NewOutage.body.runId).not.toBe(am1.body.runId);

      // 3) Stale `approved` run (>24h old, e.g. permanently DLQ'd) must NOT block generic recurrence 90 days later
      const stalePayload = {
        source: "cost-guard",
        projectSlug: "payments-api",
        severity: "high",
        title: "Stale Approved Recurrence Test",
        summary: "Testing stale approved run expiration",
      };
      const stale1 = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send(stalePayload);
      expect(stale1.status).toBe(200);
      const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
      sqlite.db
        .prepare("UPDATE runs SET status = 'approved', created_at = ?, updated_at = ? WHERE id = ?")
        .run(ninetyDaysAgo, ninetyDaysAgo, stale1.body.runId as string);

      const staleReopened = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send(stalePayload);
      expect(staleReopened.status).toBe(200);
      expect(staleReopened.body.deduplicated).toBe(false);
      expect(staleReopened.body.runId).not.toBe(stale1.body.runId);
    });

    it("accepts large Alertmanager payloads (600-char generatorURL, 300-char groupKey, 55 firing alerts) without 400", async () => {
      const server = ctx.app.getHttpServer();
      const longGeneratorUrl = `https://prometheus.example.com/graph?g0.expr=${"a".repeat(580)}`;
      const longGroupKey = `{}:{alertname="MassiveOutage",cluster="${"c".repeat(280)}"}`;
      const alerts = Array.from({ length: 55 }, (_, i) => ({
        status: "firing",
        fingerprint: `fp_bulk_${i}`,
        labels: { alertname: "MassiveOutage", instance: `pod-${i}`, severity: "critical" },
        annotations: { summary: `Pod ${i} OOMKilled` },
        generatorURL: longGeneratorUrl,
        startsAt: "2027-01-01T12:15:00Z",
      }));

      const res = await request(server)
        .post("/webhooks/alerts?project=payments-api")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send({
          receiver: "opsgate-bulk",
          status: "firing",
          groupKey: longGroupKey,
          commonLabels: { alertname: "MassiveOutage", severity: "critical" },
          alerts,
        });

      expect(res.status).toBe(200);
      expect(res.body.accepted).toBe(true);
      expect(res.body.firedCount).toBe(55);
      expect(res.body.status).toBe("awaiting_approval");
    });
  });

  describe("Alert flood protection (503 Retry-After rate limit + pending approval prioritization)", () => {
    let ctx: TestAppContext;

    beforeAll(async () => {
      ctx = await createTestApp({
        OPSGATE_ALERT_WEBHOOK_SECRET: ALERT_SECRET,
        OPSGATE_ALERT_WEBHOOK_RPM: "2",
      });
    });

    afterAll(async () => {
      await ctx?.close();
    });

    it("returns 503 with Retry-After after per-project RPM limit while allowing deduped replays and keeping pending runs visible", async () => {
      const server = ctx.app.getHttpServer();
      const sqlite = ctx.app.get(SqliteClientService);

      // First 2 distinct alerts succeed
      const r1 = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send({ alertId: "rl-1", title: "Alert 1", summary: "First firing alert" });
      expect(r1.status).toBe(200);
      const pendingRunId = r1.body.runId as string;

      const r2 = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send({ alertId: "rl-2", title: "Alert 2", summary: "Second firing alert" });
      expect(r2.status).toBe(200);

      // Replaying an existing alert must NOT be rate-limited
      const replay = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send({ alertId: "rl-1", title: "Alert 1", summary: "First firing alert" });
      expect(replay.status).toBe(200);
      expect(replay.body.deduplicated).toBe(true);

      // 3rd distinct alert within the same minute -> 503 + Retry-After so Alertmanager retries (5xx only)
      const r3 = await request(server)
        .post("/webhooks/alerts")
        .set("Authorization", `Bearer ${ALERT_SECRET}`)
        .send({ alertId: "rl-3", title: "Alert 3", summary: "Third firing alert" });
      expect(r3.status).toBe(503);
      expect(r3.headers["retry-after"]).toBe("60");

      // Even if 55 newer published runs exist, the older awaiting_approval run must remain visible in GET /api/runs
      const insertStmt = sqlite.db.prepare(
        `INSERT INTO runs (id, project_id, source, channel_id, thread_id, title, status, payload_hash, created_at, updated_at)
         VALUES (?, 'proj_default', 'webhook', 'bulk', ?, ?, 'published', 'hash', ?, ?)`,
      );
      const futureBase = Date.now() + 60_000;
      for (let i = 0; i < 55; i += 1) {
        const ts = new Date(futureBase + i * 1000).toISOString();
        insertStmt.run(`run_bulk_${i}`, `th_${i}`, `Published bulk ${i}`, ts, ts);
      }

      const listRes = await request(server)
        .get("/api/runs?projectId=proj_default")
        .set("Cookie", ctx.ownerCookie);
      expect(listRes.status).toBe(200);
      const ids = (listRes.body.runs as Array<{ id: string }>).map((r) => r.id);
      expect(ids).toContain(pendingRunId);
      expect(ids[0]).toBe(r2.body.runId); // newest awaiting_approval surfaced first
    });
  });
});
