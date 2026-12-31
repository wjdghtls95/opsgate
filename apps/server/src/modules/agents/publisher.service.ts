import { Inject, Injectable } from "@nestjs/common";
import type { AnalysisReport, ProjectRecord, PublishedLinks, RunRecord } from "@opsgate/shared";
import { DOCS_ADAPTER_TOKEN, TRACKER_ADAPTER_TOKEN } from "../../common/constants/di-tokens.js";
import { AppError } from "../../common/errors/app.error.js";
import { OutboxRepository } from "../../database/repositories/outbox.repository.js";
import { ProjectsRepository } from "../../database/repositories/projects.repository.js";
import { RunsRepository } from "../../database/repositories/runs.repository.js";
import type { DocsAdapter, TrackerAdapter } from "../../integrations/integrations.types.js";

const PUBLISH_LEASE_RENEWAL_MS = 60_000;

export function resolveProjectMessengerTarget(
  run: Pick<RunRecord, "source" | "channelId" | "threadId">,
  project: ProjectRecord | null,
): { channelId: string; threadId?: string } {
  const projectChannelId = project?.discordChannelId?.trim();

  if (run.source !== "discord" && projectChannelId) {
    return { channelId: projectChannelId, threadId: undefined };
  }

  return { channelId: run.channelId, threadId: run.threadId };
}

@Injectable()
export class PublisherService {
  private readonly inFlightRunIds = new Set<string>();

  constructor(
    @Inject(RunsRepository) private readonly runs: RunsRepository,
    @Inject(ProjectsRepository) private readonly projects: ProjectsRepository,
    @Inject(OutboxRepository) private readonly outbox: OutboxRepository,
    @Inject(DOCS_ADAPTER_TOKEN) private readonly docs: DocsAdapter,
    @Inject(TRACKER_ADAPTER_TOKEN) private readonly tracker: TrackerAdapter,
  ) {}

  isPublishing(runId: string): boolean {
    return this.inFlightRunIds.has(runId);
  }

  async publish(run: RunRecord, report: AnalysisReport, leaseJobId?: string): Promise<PublishedLinks> {
    if (this.inFlightRunIds.has(run.id)) {
      throw new AppError({
        code: "PUBLISH_ALREADY_IN_PROGRESS",
        httpStatus: 409,
        layer: "service:publisher",
        internalMessage: `Concurrent publish prevented for run ${run.id}`,
        publicMessage: "이미 발행이 진행 중인 실행 건입니다",
        projectId: run.projectId,
        runId: run.id,
      });
    }

    this.inFlightRunIds.add(run.id);

    try {
      const renewLease = () => {
        if (leaseJobId) {
          this.outbox.claimLease(leaseJobId, PUBLISH_LEASE_RENEWAL_MS);
        }
      };

      renewLease();

      const latestRun = this.runs.findById(run.id) ?? run;
      const project = this.projects.findById(latestRun.projectId);
      const existingLinks: PublishedLinks = latestRun.published ?? {
        jiraKeys: [],
        jiraUrls: [],
      };

      // Checkpoint 1: Notion summary page (skip if already created on an earlier attempt)
      let notionUrl = existingLinks.notionUrl;
      if (!notionUrl) {
        const notionPage = await this.docs.createSummaryPage(latestRun, report, {
          databaseId: project?.notionDatabaseId?.trim() || undefined,
        });
        notionUrl = notionPage.url;
        this.runs.update(latestRun.id, {
          published: {
            ...existingLinks,
            notionUrl,
          },
        });
        renewLease();
      }

      // Checkpoint 2: Jira tickets — persist & renew lease after EVERY single ticket
      const jiraKeys = [...(existingLinks.jiraKeys ?? [])];
      const jiraUrls = [...(existingLinks.jiraUrls ?? [])];
      const jiraTarget = { projectKey: project?.jiraProjectKey?.trim() || undefined };

      for (let index = jiraKeys.length; index < report.actionItems.length; index += 1) {
        const item = report.actionItems[index];
        const created = await this.tracker.createTicket(latestRun, item, notionUrl, jiraTarget);
        jiraKeys.push(created.key);
        jiraUrls.push(created.url);

        this.runs.update(latestRun.id, {
          published: {
            ...existingLinks,
            notionUrl,
            jiraKeys: [...jiraKeys],
            jiraUrls: [...jiraUrls],
          },
        });
        renewLease();
      }

      const summaryMessage = [
        `✅ **[OpsGate 등록 완료]** ${latestRun.title}`,
        `- Project: \`${latestRun.projectId}\` | Run: \`${latestRun.id}\` | 분류: \`${latestRun.triage?.category ?? "general"}\``,
        `- Notion 문서: ${notionUrl}`,
        jiraKeys.length > 0 ? `- Jira 티켓: ${jiraKeys.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      const messengerTarget = resolveProjectMessengerTarget(latestRun, project);

      const { job } = this.outbox.enqueue({
        projectId: latestRun.projectId,
        idempotencyKey: `publish-notify:${latestRun.projectId}:${latestRun.id}:${latestRun.payloadHash}`,
        target: "messenger",
        payload: {
          channelId: messengerTarget.channelId,
          threadId: messengerTarget.threadId,
          content: summaryMessage,
          imageUrl: report.visual.previewUrl,
        },
      });

      const links: PublishedLinks = {
        notionUrl,
        jiraKeys,
        jiraUrls,
        messengerMessageId: job.id,
      };

      this.runs.update(latestRun.id, { status: "published", published: links });

      return links;
    } finally {
      this.inFlightRunIds.delete(run.id);
    }
  }
}
