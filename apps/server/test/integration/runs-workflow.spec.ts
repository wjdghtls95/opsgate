import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
});
