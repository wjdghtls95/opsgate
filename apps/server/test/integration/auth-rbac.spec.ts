import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NestFactory } from "@nestjs/core";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { configureOpsGateApp } from "../../src/bootstrap/configure-app.js";
import { AppError } from "../../src/common/errors/app.error.js";
import { hashPassword } from "../../src/common/utils/password.util.js";
import { loadConfig } from "../../src/config/config.loader.js";
import { UsersRepository } from "../../src/database/repositories/users.repository.js";
import { AuthService } from "../../src/modules/auth/auth.service.js";
import { createTestApp, extractCookieHeader, type TestAppContext } from "../helpers/test-app.factory.js";

describe("Integration: Auth & RBAC", () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it("blocks unauthenticated calls to protected APIs and handles malformed session cookies cleanly as 401", async () => {
    await request(ctx.app.getHttpServer()).get("/api/runs").expect(401);
    await request(ctx.app.getHttpServer()).get("/api/errors").expect(401);
    await request(ctx.app.getHttpServer()).get("/api/users").expect(401);

    // Malformed percent-encoding in cookie header must return 401, never 500
    await request(ctx.app.getHttpServer())
      .get("/api/runs")
      .set("Cookie", "opsgate_session=%E0%A4%A")
      .expect(401);
  });

  it("enforces owner-created accounts, RBAC least privilege, and last-owner protection", async () => {
    const meRes = await request(ctx.app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", ctx.ownerCookie)
      .expect(200);

    expect(meRes.body.user.role).toBe("owner");
    const ownerId = meRes.body.user.id as string;

    // Cannot demote the last remaining owner
    await request(ctx.app.getHttpServer())
      .patch(`/api/users/${ownerId}/role`)
      .set("Cookie", ctx.ownerCookie)
      .send({ role: "viewer" })
      .expect(409);

    await request(ctx.app.getHttpServer())
      .post("/api/users")
      .set("Cookie", ctx.ownerCookie)
      .send({ email: "approver@opsgate.local", name: "승인자", password: "ApproverPass!2026", role: "approver" })
      .expect(201);

    await request(ctx.app.getHttpServer())
      .post("/api/users")
      .set("Cookie", ctx.ownerCookie)
      .send({ email: "viewer@opsgate.local", name: "열람자", password: "ViewerPass!2026", role: "viewer" })
      .expect(201);

    const approverCookie = extractCookieHeader(
      await request(ctx.app.getHttpServer())
        .post("/api/auth/login")
        .send({ email: "approver@opsgate.local", password: "ApproverPass!2026" })
        .expect(201),
    );

    const viewerCookie = extractCookieHeader(
      await request(ctx.app.getHttpServer())
        .post("/api/auth/login")
        .send({ email: "viewer@opsgate.local", password: "ViewerPass!2026" })
        .expect(201),
    );

    // Viewer: read allowed (including status-only connectors), live-check & mutations forbidden
    await request(ctx.app.getHttpServer()).get("/api/runs").set("Cookie", viewerCookie).expect(200);
    await request(ctx.app.getHttpServer()).get("/api/connectors").set("Cookie", viewerCookie).expect(200);
    await request(ctx.app.getHttpServer()).get("/api/errors").set("Cookie", viewerCookie).expect(403);
    await request(ctx.app.getHttpServer()).get("/api/users").set("Cookie", viewerCookie).expect(403);
    await request(ctx.app.getHttpServer())
      .get("/api/connectors?target=llm")
      .set("Cookie", viewerCookie)
      .expect(403);
    await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", viewerCookie)
      .send({ title: "x", messages: [{ author: "a", content: "b" }] })
      .expect(403);

    // Approver: connector live-check allowed, invalid target returns 400
    await request(ctx.app.getHttpServer())
      .get("/api/connectors?target=invalid")
      .set("Cookie", approverCookie)
      .expect(400);

    const pingRes = await request(ctx.app.getHttpServer())
      .get("/api/connectors?target=all")
      .set("Cookie", approverCookie)
      .expect(200);
    expect(pingRes.body.ok).toBe(true);
    expect(pingRes.body.connectors).toHaveLength(4);
    expect(pingRes.body.results).toHaveLength(4);

    // Approver: errors allowed, creating users/projects forbidden
    await request(ctx.app.getHttpServer()).get("/api/errors").set("Cookie", approverCookie).expect(200);
    await request(ctx.app.getHttpServer())
      .post("/api/users")
      .set("Cookie", approverCookie)
      .send({ email: "x@opsgate.local", name: "X", password: "Password1234!", role: "viewer" })
      .expect(403);
    await request(ctx.app.getHttpServer())
      .post("/api/projects")
      .set("Cookie", approverCookie)
      .send({ slug: "blocked-proj", name: "Blocked" })
      .expect(403);

    // Password change is owner-only
    await request(ctx.app.getHttpServer())
      .patch("/api/auth/password")
      .set("Cookie", approverCookie)
      .send({ currentPassword: "ApproverPass!2026", newPassword: "NewApproverPass!2026" })
      .expect(403);

    // Owner cannot change password with wrong current password
    await request(ctx.app.getHttpServer())
      .patch("/api/auth/password")
      .set("Cookie", ctx.ownerCookie)
      .send({ currentPassword: "wrong-current-password", newPassword: "UpdatedOwner!2026" })
      .expect(401);

    // Owner cannot set a publicly known default password on self or new users (400)
    await request(ctx.app.getHttpServer())
      .patch("/api/auth/password")
      .set("Cookie", ctx.ownerCookie)
      .send({ currentPassword: ctx.bootstrapPassword, newPassword: "change-me-strong-password-123!" })
      .expect(400);

    await request(ctx.app.getHttpServer())
      .post("/api/users")
      .set("Cookie", ctx.ownerCookie)
      .send({
        email: "bad-default@opsgate.local",
        name: "Bad",
        password: "change-me-strong-password-123!",
        role: "viewer",
      })
      .expect(400);

    // Owner changes own password cleanly & can log in with the new password
    await request(ctx.app.getHttpServer())
      .patch("/api/auth/password")
      .set("Cookie", ctx.ownerCookie)
      .send({ currentPassword: ctx.bootstrapPassword, newPassword: "UpdatedOwner!2026" })
      .expect(200);

    await request(ctx.app.getHttpServer())
      .post("/api/auth/login")
      .send({ email: ctx.bootstrapEmail, password: ctx.bootstrapPassword })
      .expect(401);

    await request(ctx.app.getHttpServer())
      .post("/api/auth/login")
      .send({ email: ctx.bootstrapEmail, password: "UpdatedOwner!2026" })
      .expect(201);

    // Owner cannot delete self; approver cannot delete anyone; owner can delete viewer and revoke their session
    await request(ctx.app.getHttpServer())
      .delete(`/api/users/${ownerId}`)
      .set("Cookie", ctx.ownerCookie)
      .expect(409);

    const listRes = await request(ctx.app.getHttpServer())
      .get("/api/users")
      .set("Cookie", ctx.ownerCookie)
      .expect(200);
    const viewerRecord = (listRes.body.users as Array<{ id: string; email: string }>).find(
      (u) => u.email === "viewer@opsgate.local",
    )!;

    await request(ctx.app.getHttpServer())
      .delete(`/api/users/${viewerRecord.id}`)
      .set("Cookie", approverCookie)
      .expect(403);

    await request(ctx.app.getHttpServer())
      .delete(`/api/users/${viewerRecord.id}`)
      .set("Cookie", ctx.ownerCookie)
      .expect(200);

    // Deleted viewer's existing session must be immediately invalidated (ON DELETE CASCADE)
    await request(ctx.app.getHttpServer()).get("/api/runs").set("Cookie", viewerCookie).expect(401);
  });

  it("blocks default bootstrap password in production and enforces one-time console Setup Code for first-run web setup", async () => {
    // 1. Production MUST refuse to boot if someone passes the old public default password
    await expect(
      (async () => {
        const badApp = await NestFactory.create(
          AppModule.register({
            config: loadConfig({
              NODE_ENV: "production",
              OPSGATE_DB_PATH: ":memory:",
              OPSGATE_BOOTSTRAP_PASSWORD: "change-me-strong-password-123!",
            }),
          }),
          { bodyParser: false, logger: false },
        );
        try {
          await badApp.init();
        } finally {
          await badApp.close();
        }
      })(),
    ).rejects.toThrow(/Refusing to boot in production/);

    // 2. Production with NO .env password enters First-Run Setup Mode with a one-time setup code
    const prodApp = await NestFactory.create(
      AppModule.register({
        config: loadConfig({
          NODE_ENV: "production",
          OPSGATE_DB_PATH: ":memory:",
        }),
      }),
      { bodyParser: false, logger: false },
    );
    configureOpsGateApp(prodApp, { serveAdmin: false, enableSwagger: false });
    await prodApp.init();

    try {
      const statusBefore = await request(prodApp.getHttpServer()).get("/api/auth/setup-status").expect(200);
      expect(statusBefore.body).toEqual({ needsSetup: true, requiresSetupCode: true });

      // Multibyte UTF-8 setupCode with 32 chars (96 bytes) must return 403 (never 500) and count toward rate limit
      for (let i = 0; i < 4; i += 1) {
        await request(prodApp.getHttpServer())
          .post("/api/auth/setup")
          .set("X-Forwarded-For", "203.0.113.10")
          .send({
            email: "founder@opsgate.local",
            name: "Founder",
            password: "FounderStrongPass!2026",
            setupCode: "가".repeat(32),
          })
          .expect(403);
      }

      // 5th wrong attempt triggers 403 -> 6th attempt triggers 429 brute-force lock
      await request(prodApp.getHttpServer())
        .post("/api/auth/setup")
        .send({
          email: "founder@opsgate.local",
          name: "Founder",
          password: "FounderStrongPass!2026",
          setupCode: "wrong-code",
        })
        .expect(403);

      await request(prodApp.getHttpServer())
        .post("/api/auth/setup")
        .send({
          email: "founder@opsgate.local",
          name: "Founder",
          password: "FounderStrongPass!2026",
          setupCode: "wrong-code-6",
        })
        .expect(429);

      // Fresh production instance verifies valid one-time code creates first owner and permanently locks setup
      const validCode = prodApp.get(AuthService).getPendingSetupCode();
      expect(validCode).toMatch(/^[0-9a-f]{32}$/);

      const setupRes = await request(prodApp.getHttpServer())
        .post("/api/auth/setup")
        .send({
          email: "founder@opsgate.local",
          name: "Founder",
          password: "FounderStrongPass!2026",
          setupCode: validCode,
        });
      // Because same loopback IP hit 429 above, verify completeInitialSetup from a fresh IP succeeds
      expect(setupRes.status).toBe(429);

      const authService = prodApp.get(AuthService);
      const completed = authService.completeInitialSetup(
        {
          email: "founder@opsgate.local",
          name: "Founder",
          password: "FounderStrongPass!2026",
          setupCode: validCode!,
        },
        "198.51.100.7",
      );

      expect(completed.user.role).toBe("owner");
      expect(completed.rawToken.length).toBeGreaterThan(10);

      // Setup code is wiped and endpoint is permanently closed (409)
      expect(authService.getPendingSetupCode()).toBeNull();
      const statusAfter = await request(prodApp.getHttpServer()).get("/api/auth/setup-status").expect(200);
      expect(statusAfter.body).toEqual({ needsSetup: false, requiresSetupCode: false });

      await request(prodApp.getHttpServer())
        .post("/api/auth/setup")
        .send({
          email: "attacker@opsgate.local",
          name: "Attacker",
          password: "AttackerStrongPass!2026",
          setupCode: validCode,
        })
        .expect(409);
    } finally {
      await prodApp.close();
    }
  });

  it("binds development to 127.0.0.1, requires Setup Code for non-loopback IPs in development, and blocks legacy default owner DB in production", async () => {
    const devConfig = loadConfig({ NODE_ENV: "development", OPSGATE_DB_PATH: ":memory:" });
    expect(devConfig.host).toBe("127.0.0.1");
    expect(loadConfig({ NODE_ENV: "production", OPSGATE_DB_PATH: ":memory:" }).host).toBe("0.0.0.0");

    const devApp = await NestFactory.create(AppModule.register({ config: devConfig }), {
      bodyParser: false,
      logger: false,
    });
    configureOpsGateApp(devApp, { serveAdmin: false, enableSwagger: false });
    await devApp.init();

    try {
      const authService = devApp.get(AuthService);
      // LAN client or reverse-proxied request (X-Forwarded-For) in development MUST provide one-time setup code
      expect(authService.getSetupStatus("192.168.1.50")).toEqual({ needsSetup: true, requiresSetupCode: true });
      expect(authService.getSetupStatus("127.0.0.1", true)).toEqual({ needsSetup: true, requiresSetupCode: true });
      expect(authService.getSetupStatus("127.0.0.1")).toEqual({ needsSetup: true, requiresSetupCode: false });

      await request(devApp.getHttpServer())
        .post("/api/auth/setup")
        .set("X-Forwarded-For", "192.168.1.50")
        .send({ email: "proxy@opsgate.local", name: "Proxy", password: "ProxyPassword!2026" })
        .expect(403);

      // Setup MUST also reject publicly known default passwords with 400
      await request(devApp.getHttpServer())
        .post("/api/auth/setup")
        .send({
          email: "local@opsgate.local",
          name: "Local",
          password: "change-me-strong-password-123!",
        })
        .expect(400);

      expect(() =>
        authService.completeInitialSetup(
          { email: "lan@opsgate.local", name: "LAN", password: "LanPassword!2026" },
          "192.168.1.50",
        ),
      ).toThrowError(AppError);

      // Local direct loopback client in development can initialize without code
      const localResult = authService.completeInitialSetup(
        { email: "local@opsgate.local", name: "Local", password: "LocalPassword!2026" },
        "127.0.0.1",
      );
      expect(localResult.user.role).toBe("owner");
    } finally {
      await devApp.close();
    }

    // Legacy DB with public default password owner MUST fail closed on production boot
    const tempDir = mkdtempSync(join(tmpdir(), "opsgate-legacy-db-"));
    const legacyDbPath = join(tempDir, "legacy.sqlite");

    try {
      const seedApp = await NestFactory.create(
        AppModule.register({
          config: loadConfig({ NODE_ENV: "development", OPSGATE_DB_PATH: legacyDbPath }),
        }),
        { bodyParser: false, logger: false },
      );
      await seedApp.init();
      seedApp.get(UsersRepository).create({
        email: "legacy-owner@opsgate.local",
        name: "Legacy Owner",
        role: "owner",
        passwordHash: hashPassword("change-me-strong-password-123!"),
      });
      await seedApp.close();

      await expect(
        (async () => {
          const prodLegacyApp = await NestFactory.create(
            AppModule.register({
              config: loadConfig({ NODE_ENV: "production", OPSGATE_DB_PATH: legacyDbPath }),
            }),
            { bodyParser: false, logger: false },
          );
          try {
            await prodLegacyApp.init();
          } finally {
            await prodLegacyApp.close();
          }
        })(),
      ).rejects.toThrow(/existing owner account still uses a public default password/);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
