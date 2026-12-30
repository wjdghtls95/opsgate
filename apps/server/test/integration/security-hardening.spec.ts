import { sign } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, type TestAppContext } from "../helpers/test-app.factory.js";

describe("Integration: Security Hardening", () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it("exposes hardened security headers on public health endpoint", async () => {
    const res = await request(ctx.app.getHttpServer()).get("/api/health").expect(200);

    expect(res.body.ok).toBe(true);
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
  });

  it("defends against brute-force login (429), 300KB DoS (413), malformed JSON (400), SQLi/XSS, and Discord replay", async () => {
    for (let i = 0; i < 5; i += 1) {
      await request(ctx.app.getHttpServer())
        .post("/api/auth/login")
        .send({ email: "bruteforce@opsgate.local", password: "wrong-password" })
        .expect(401);
    }

    await request(ctx.app.getHttpServer())
      .post("/api/auth/login")
      .send({ email: "bruteforce@opsgate.local", password: "wrong-password" })
      .expect(429);

    const oversizedPayload = "A".repeat(300 * 1024);
    const tooLarge = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ title: "big", messages: [{ author: "a", content: oversizedPayload }] }))
      .expect(413);

    expect(tooLarge.body.code).toBe("PAYLOAD_TOO_LARGE");

    const badJson = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .set("Content-Type", "application/json")
      .send('{"broken": ')
      .expect(400);

    expect(badJson.body.code).toBe("MALFORMED_JSON");

    const sqliPayload = "'; DROP TABLE users; -- <script>alert(1)</script>\u0000";
    await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        title: sqliPayload,
        messages: [{ author: "attacker", content: sqliPayload }],
      })
      .expect(201);

    const usersStillThere = await request(ctx.app.getHttpServer())
      .get("/api/users")
      .set("Cookie", ctx.ownerCookie)
      .expect(200);

    expect(usersStillThere.body.users.length).toBeGreaterThanOrEqual(1);

    // Discord Ed25519 PING valid, invalid signature 401, >5m replay 401
    const rawPing = JSON.stringify({ type: 1 });
    const nowTs = String(Math.floor(Date.now() / 1000));
    const validSig = sign(null, Buffer.from(nowTs + rawPing, "utf8"), ctx.discordPrivateKey).toString("hex");

    const pingOk = await request(ctx.app.getHttpServer())
      .post("/webhooks/discord")
      .set("Content-Type", "application/json")
      .set("x-signature-ed25519", validSig)
      .set("x-signature-timestamp", nowTs)
      .send(rawPing)
      .expect(200);

    expect(pingOk.body).toEqual({ type: 1 });

    await request(ctx.app.getHttpServer())
      .post("/webhooks/discord")
      .set("Content-Type", "application/json")
      .set("x-signature-ed25519", "00".repeat(64))
      .set("x-signature-timestamp", nowTs)
      .send(rawPing)
      .expect(401);

    const replayTs = String(Math.floor(Date.now() / 1000) - 600);
    const replaySig = sign(null, Buffer.from(replayTs + rawPing, "utf8"), ctx.discordPrivateKey).toString("hex");

    await request(ctx.app.getHttpServer())
      .post("/webhooks/discord")
      .set("Content-Type", "application/json")
      .set("x-signature-ed25519", replaySig)
      .set("x-signature-timestamp", replayTs)
      .send(rawPing)
      .expect(401);
  });
});
