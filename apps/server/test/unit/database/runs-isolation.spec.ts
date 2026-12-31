import { describe, expect, it } from "vitest";
import { computePayloadHash } from "../../../src/common/utils/crypto.util.js";
import { createInMemoryDatabase } from "../../helpers/test-database.factory.js";

describe("RunsRepository isolation & hash-bound approval", () => {
  it("isolates runs across projects and invalidates approval ledger when payloadHash mutates", () => {
    const db = createInMemoryDatabase();

    try {
      const projectB = db.projects.create({ slug: "proj-b", name: "프로젝트 B", description: "" });

      const runA = db.runs.create({
        projectId: "proj_default",
        source: "admin",
        channelId: "c1",
        threadId: "t1",
        title: "A 작업",
        payloadHash: computePayloadHash({ v: 1 }),
      });

      const runB = db.runs.create({
        projectId: projectB.id,
        source: "admin",
        channelId: "c2",
        threadId: "t2",
        title: "B 작업",
        payloadHash: computePayloadHash({ v: 2 }),
      });

      expect(db.runs.list("proj_default").map((run) => run.id)).toEqual([runA.id]);
      expect(db.runs.list(projectB.id).map((run) => run.id)).toEqual([runB.id]);

      db.runs.createApprovalLedger(runA.id, runA.payloadHash);
      db.runs.update(runA.id, { payloadHash: computePayloadHash({ v: 999 }) });

      const latest = db.runs.findLatestApproval(runA.id);
      expect(latest?.status).toBe("invalidated");

      expect(() =>
        db.runs.decideApproval({
          runId: runA.id,
          decision: "approved",
          actor: "owner@opsgate.local",
          expectedHash: runA.payloadHash,
        }),
      ).toThrow();
    } finally {
      db.close();
    }
  });
});
