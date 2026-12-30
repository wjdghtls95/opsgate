import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, type TestAppContext } from "../helpers/test-app.factory.js";

describe("Integration: External/Internal Error Isolation", () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it("hides internal 404/500 causes externally while persisting masked diagnostics in error_logs", async () => {
    const notFound = await request(ctx.app.getHttpServer())
      .get("/api/runs/run_does_not_exist")
      .set("Cookie", ctx.ownerCookie)
      .expect(404);

    expect(notFound.body.error).toBe("Not Found");
    expect(notFound.body.code).toBe("ERR_NOT_FOUND");
    expect(notFound.body.traceId).toMatch(/^err_/);

    const trace404 = await request(ctx.app.getHttpServer())
      .get(`/api/errors/trace/${notFound.body.traceId}`)
      .set("Cookie", ctx.ownerCookie)
      .expect(200);

    expect(trace404.body.errorLog.layer).toBe("controller:runs");
    expect(trace404.body.errorLog.errorCode).toBe("RUN_NOT_FOUND");

    const ingested = await request(ctx.app.getHttpServer())
      .post("/api/runs/ingest")
      .set("Cookie", ctx.ownerCookie)
      .send({
        title: "500 에러 격리 검증",
        messages: [{ author: "ops", content: "결제 요금 변경 요청 검토" }],
      })
      .expect(201);

    ctx.docsAdapter.throwOnceMessage = "SQLite boom with leaked key sk-live-supersecret9999999";

    const boom = await request(ctx.app.getHttpServer())
      .post(`/api/runs/${ingested.body.run.id}/approve`)
      .set("Cookie", ctx.ownerCookie)
      .send({ decision: "approved", expectedHash: ingested.body.run.payloadHash })
      .expect(500);

    expect(boom.body.error).toBe("Internal Server Error");
    expect(boom.body.code).toBe("ERR_INTERNAL");
    expect(JSON.stringify(boom.body)).not.toContain("SQLite");
    expect(JSON.stringify(boom.body)).not.toContain("sk-live");

    const trace500 = await request(ctx.app.getHttpServer())
      .get(`/api/errors/trace/${boom.body.traceId}`)
      .set("Cookie", ctx.ownerCookie)
      .expect(200);

    expect(trace500.body.errorLog.httpStatus).toBe(500);
    expect(trace500.body.errorLog.layer).toBe("runtime:unhandled");
    expect(trace500.body.errorLog.internalMessage).toContain("[MASKED_SECRET]");
    expect(trace500.body.errorLog.internalMessage).not.toContain("supersecret9999999");
    expect(trace500.body.errorLog.stackTrace).toContain("FaultInjectableDocsAdapter");

    const resolved = await request(ctx.app.getHttpServer())
      .post(`/api/errors/${trace500.body.errorLog.id}/resolve`)
      .set("Cookie", ctx.ownerCookie)
      .expect(201);

    expect(resolved.body.errorLog.resolved).toBe(true);
  });
});
