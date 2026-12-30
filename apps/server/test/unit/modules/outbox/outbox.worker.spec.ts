import { describe, expect, it } from "vitest";
import { MockMessengerAdapter } from "../../../../src/integrations/mock/mock.adapters.js";
import { OutboxWorker } from "../../../../src/modules/outbox/outbox.worker.js";
import { createInMemoryDatabase } from "../../../helpers/test-database.factory.js";

describe("OutboxWorker", () => {
  it("deduplicates idempotency keys, moves repeated failures to DLQ with error_logs, and recovers on requeue", async () => {
    const db = createInMemoryDatabase();

    try {
      const messenger = new MockMessengerAdapter();
      messenger.failNextCount = 4;

      const worker = new OutboxWorker(db.outbox, db.errorLogs, messenger, 0);

      const first = db.outbox.enqueue({
        projectId: "proj_default",
        idempotencyKey: "dedupe-key-1",
        target: "messenger",
        payload: { channelId: "c1", content: "hello" },
        maxAttempts: 4,
      });

      const second = db.outbox.enqueue({
        projectId: "proj_default",
        idempotencyKey: "dedupe-key-1",
        target: "messenger",
        payload: { channelId: "c1", content: "hello" },
      });

      expect(first.deduplicated).toBe(false);
      expect(second.deduplicated).toBe(true);
      expect(second.job.id).toBe(first.job.id);

      const futureIso = new Date(Date.now() + 10_000).toISOString();

      for (let i = 0; i < 4; i += 1) {
        await worker.processDueJobs(futureIso);
      }

      const jobsAfterDlq = db.outbox.list("proj_default");
      expect(jobsAfterDlq[0].status).toBe("dlq");
      expect(jobsAfterDlq[0].attempts).toBe(4);
      expect(db.errorLogs.list("proj_default").some((log) => log.errorCode === "OUTBOX_MOVED_TO_DLQ")).toBe(true);

      db.outbox.requeueDlqJob(first.job.id);
      const summary = await worker.processDueJobs(futureIso);

      expect(summary.sent).toBe(1);
      expect(db.outbox.list("proj_default")[0].status).toBe("sent");
    } finally {
      db.close();
    }
  });
});
