import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
});
