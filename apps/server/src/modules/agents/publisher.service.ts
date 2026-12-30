import { Inject, Injectable } from "@nestjs/common";
import type { AnalysisReport, PublishedLinks, RunRecord } from "@opsgate/shared";
import { DOCS_ADAPTER_TOKEN, TRACKER_ADAPTER_TOKEN } from "../../common/constants/di-tokens.js";
import { OutboxRepository } from "../../database/repositories/outbox.repository.js";
import { RunsRepository } from "../../database/repositories/runs.repository.js";
import type { DocsAdapter, TrackerAdapter } from "../../integrations/integrations.types.js";

@Injectable()
export class PublisherService {
  constructor(
    @Inject(RunsRepository) private readonly runs: RunsRepository,
    @Inject(OutboxRepository) private readonly outbox: OutboxRepository,
    @Inject(DOCS_ADAPTER_TOKEN) private readonly docs: DocsAdapter,
    @Inject(TRACKER_ADAPTER_TOKEN) private readonly tracker: TrackerAdapter,
  ) {}

  async publish(run: RunRecord, report: AnalysisReport): Promise<PublishedLinks> {
    const notionPage = await this.docs.createSummaryPage(run, report);
    const jiraTickets = await this.tracker.createTickets(run, report, notionPage.url);

    const summaryMessage = [
      `✅ **[OpsGate 등록 완료]** ${run.title}`,
      `- Project: \`${run.projectId}\` | Run: \`${run.id}\` | 분류: \`${run.triage?.category ?? "general"}\``,
      `- Notion 문서: ${notionPage.url}`,
      jiraTickets.keys.length > 0 ? `- Jira 티켓: ${jiraTickets.keys.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const { job } = this.outbox.enqueue({
      projectId: run.projectId,
      idempotencyKey: `publish-notify:${run.projectId}:${run.id}:${run.payloadHash}`,
      target: "messenger",
      payload: {
        channelId: run.channelId,
        threadId: run.threadId,
        content: summaryMessage,
        imageUrl: report.visual.previewUrl,
      },
    });

    const links: PublishedLinks = {
      notionUrl: notionPage.url,
      jiraKeys: jiraTickets.keys,
      jiraUrls: jiraTickets.urls,
      messengerMessageId: job.id,
    };

    this.runs.update(run.id, { status: "published", published: links });

    return links;
  }
}
