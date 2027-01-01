import { Inject, Injectable, type BeforeApplicationShutdown } from "@nestjs/common";
import type { AnalysisReport, ProjectRecord, PublishedLinks, PublishInFlightStep, RunRecord } from "@opsgate/shared";
import { DOCS_ADAPTER_TOKEN, TRACKER_ADAPTER_TOKEN } from "../../common/constants/di-tokens.js";
import { AppError } from "../../common/errors/app.error.js";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import { isUncertainPublishError, toUncertainPublishError } from "../../common/utils/publish-error.util.js";
import { matchesPublishHash } from "../../common/utils/publish-hash.util.js";
import { OutboxRepository } from "../../database/repositories/outbox.repository.js";
import { ProjectsRepository } from "../../database/repositories/projects.repository.js";
import { RunsRepository } from "../../database/repositories/runs.repository.js";
import type { DocsAdapter, TrackerAdapter } from "../../integrations/integrations.types.js";

const PUBLISH_LEASE_RENEWAL_MS = 60_000;
const DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS = 25_000;

export function isDeferredShutdownError(err: unknown): boolean {
  return err instanceof AppError && err.code === "PUBLISH_DEFERRED_SHUTDOWN";
}

function createDeferredShutdownError(runId: string, projectId: string, detail: string): AppError {
  return new AppError({
    code: "PUBLISH_DEFERRED_SHUTDOWN",
    httpStatus: 503,
    layer: "service:publisher",
    internalMessage: `Publish deferred due to graceful shutdown for run ${runId}: ${detail}`,
    publicMessage: "서버 종료 중이라 현재까지 저장된 항목까지만 완료했습니다. 재시작 시 남은 항목이 자동으로 이어서 발행됩니다",
    projectId,
    runId,
  });
}

function stripInFlightStep(links: PublishedLinks): PublishedLinks {
  const copy: PublishedLinks = { ...links };
  delete copy.inFlightStep;
  return copy;
}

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
export class PublisherService implements BeforeApplicationShutdown {
  private readonly inFlightRunIds = new Set<string>();
  private readonly activePublishes = new Set<Promise<unknown>>();
  private draining = false;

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

  isDraining(): boolean {
    return this.draining;
  }

  beginShutdownDrain(): void {
    this.draining = true;
  }

  async waitForInFlight(timeoutMs = DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS): Promise<void> {
    if (this.activePublishes.size === 0) {
      return;
    }

    const pending = Promise.allSettled([...this.activePublishes]);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        pending,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.draining = true;
    await this.waitForInFlight();
  }

  async publish(
    run: RunRecord,
    report: AnalysisReport,
    leaseJobId?: string,
    expectedJobHash?: string,
  ): Promise<PublishedLinks> {
    const task = this.executePublish(run, report, leaseJobId, expectedJobHash);
    this.activePublishes.add(task);
    try {
      return await task;
    } finally {
      this.activePublishes.delete(task);
    }
  }

  private async executePublish(
    run: RunRecord,
    report: AnalysisReport,
    leaseJobId?: string,
    expectedJobHash?: string,
  ): Promise<PublishedLinks> {
    if (this.draining) {
      throw createDeferredShutdownError(run.id, run.projectId, "shutdown already in progress before publish started");
    }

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

      const latestRun = this.runs.findById(run.id);
      if (!latestRun) {
        throw new AppError({
          code: "RUN_NOT_FOUND",
          httpStatus: 404,
          layer: "service:publisher",
          internalMessage: `Run not found on publish: ${run.id}`,
          runId: run.id,
        });
      }

      this.assertAuthorizedToPublish(latestRun, report, expectedJobHash ?? run.payloadHash);

      const project = this.projects.findById(latestRun.projectId);
      const existingLinks: PublishedLinks = latestRun.published ?? {
        jiraKeys: [],
        jiraUrls: [],
      };

      // Crash/SIGKILL recovery guard (Option A): if a previous process terminated after persisting `inFlightStep`
      // without recording the response, NEVER blindly re-create — halt as `publish_uncertain` for human verification.
      if (existingLinks.inFlightStep) {
        const step = existingLinks.inFlightStep;
        const stepLabel =
          step.target === "jira" && typeof step.itemIndex === "number"
            ? `#${step.itemIndex + 1}/${report.actionItems.length}`
            : undefined;
        throw toUncertainPublishError(
          step.target,
          latestRun.id,
          latestRun.projectId,
          new Error(`Previous process terminated mid-request (startedAt=${step.startedAt})`),
          stepLabel,
        );
      }

      // Use snapshotted publish targets strictly when present; only fall back to live project on legacy runs (publishTargets === null).
      let effectiveNotionDatabaseId: string | undefined;
      let effectiveJiraProjectKey: string | undefined;

      if (latestRun.publishTargets !== null) {
        if (this.docs.isLive && !latestRun.publishTargets.notionDatabaseId) {
          throw new AppError({
            code: "PUBLISH_TARGET_DRIFT",
            httpStatus: 409,
            layer: "service:publisher",
            internalMessage: `Blocked live Notion publish for run ${latestRun.id}: approved snapshot had notionDatabaseId=null`,
            publicMessage: "승인 시점에는 Notion이 미설정(Mock) 상태였으나 현재 실연동이 활성화되어 발행을 차단했습니다. 재검토 후 다시 등록해 주세요",
            projectId: latestRun.projectId,
            runId: latestRun.id,
          });
        }
        if (this.tracker.isLive && !latestRun.publishTargets.jiraProjectKey) {
          throw new AppError({
            code: "PUBLISH_TARGET_DRIFT",
            httpStatus: 409,
            layer: "service:publisher",
            internalMessage: `Blocked live Jira publish for run ${latestRun.id}: approved snapshot had jiraProjectKey=null`,
            publicMessage: "승인 시점에는 Jira가 미설정(Mock) 상태였으나 현재 실연동이 활성화되어 발행을 차단했습니다. 재검토 후 다시 등록해 주세요",
            projectId: latestRun.projectId,
            runId: latestRun.id,
          });
        }
        effectiveNotionDatabaseId = latestRun.publishTargets.notionDatabaseId ?? undefined;
        effectiveJiraProjectKey = latestRun.publishTargets.jiraProjectKey ?? undefined;
      } else {
        effectiveNotionDatabaseId = project?.notionDatabaseId?.trim() || undefined;
        effectiveJiraProjectKey = project?.jiraProjectKey?.trim() || undefined;
      }

      let currentLinks: PublishedLinks = stripInFlightStep(existingLinks);

      // Checkpoint 1: Notion summary page (skip if already created on an earlier attempt)
      let notionUrl = currentLinks.notionUrl;
      if (!notionUrl) {
        if (this.draining) {
          throw createDeferredShutdownError(latestRun.id, latestRun.projectId, "paused before Notion creation");
        }

        const notionStep: PublishInFlightStep = { target: "notion", startedAt: new Date().toISOString() };
        this.runs.update(latestRun.id, {
          published: {
            ...currentLinks,
            inFlightStep: notionStep,
          },
        });

        let notionPage;
        try {
          notionPage = await this.docs.createSummaryPage(latestRun, report, {
            databaseId: effectiveNotionDatabaseId || undefined,
          });
        } catch (err) {
          if (isUncertainPublishError(err)) {
            throw toUncertainPublishError("notion", latestRun.id, latestRun.projectId, err);
          }
          // Definite not-created error -> clear inFlightStep so Outbox retry can safely try again.
          this.runs.update(latestRun.id, { published: currentLinks });
          throw err;
        }
        notionUrl = notionPage.url;
        currentLinks = {
          ...currentLinks,
          notionUrl,
        };
        this.runs.update(latestRun.id, {
          published: currentLinks,
        });
        renewLease();
      }

      // Checkpoint 2: Jira tickets — persist & renew lease after EVERY single ticket
      const jiraKeys = [...(currentLinks.jiraKeys ?? [])];
      const jiraUrls = [...(currentLinks.jiraUrls ?? [])];
      const jiraTarget = { projectKey: effectiveJiraProjectKey || undefined };

      for (let index = jiraKeys.length; index < report.actionItems.length; index += 1) {
        // During graceful shutdown, stop BEFORE starting the next external ticket so already-saved progress is preserved cleanly.
        if (this.draining) {
          throw createDeferredShutdownError(
            latestRun.id,
            latestRun.projectId,
            `paused before Jira item #${index + 1}/${report.actionItems.length}`,
          );
        }

        const item = report.actionItems[index];
        const jiraStep: PublishInFlightStep = {
          target: "jira",
          itemIndex: index,
          startedAt: new Date().toISOString(),
        };
        this.runs.update(latestRun.id, {
          published: {
            ...currentLinks,
            notionUrl,
            jiraKeys: [...jiraKeys],
            jiraUrls: [...jiraUrls],
            inFlightStep: jiraStep,
          },
        });

        let created;
        try {
          created = await this.tracker.createTicket(latestRun, item, notionUrl, jiraTarget);
        } catch (err) {
          if (isUncertainPublishError(err)) {
            throw toUncertainPublishError(
              "jira",
              latestRun.id,
              latestRun.projectId,
              err,
              `#${index + 1}/${report.actionItems.length}`,
            );
          }
          // Definite not-created error -> clear inFlightStep so Outbox retry can safely try again.
          this.runs.update(latestRun.id, {
            published: {
              ...currentLinks,
              notionUrl,
              jiraKeys: [...jiraKeys],
              jiraUrls: [...jiraUrls],
            },
          });
          throw err;
        }
        jiraKeys.push(created.key);
        jiraUrls.push(created.url);
        currentLinks = {
          ...currentLinks,
          notionUrl,
          jiraKeys: [...jiraKeys],
          jiraUrls: [...jiraUrls],
        };

        this.runs.update(latestRun.id, {
          published: currentLinks,
        });
        renewLease();
      }

      const jiraLinksMarkdown = jiraKeys
        .map((key, idx) => (jiraUrls[idx] ? `[${key}](${jiraUrls[idx]})` : key))
        .join(", ");

      const summaryMessage = [
        `**[OpsGate 등록 완료]** ${maskSensitiveData(latestRun.title)}`,
        `- Project: \`${latestRun.projectId}\` | Run: \`${latestRun.id}\` | 분류: \`${latestRun.triage?.category ?? "general"}\``,
        `- Notion 문서: ${notionUrl}`,
        jiraKeys.length > 0 ? `- Jira 티켓: ${jiraLinksMarkdown}` : "",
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
        ...(currentLinks.manualCheckpoints?.length
          ? { manualCheckpoints: currentLinks.manualCheckpoints }
          : {}),
      };

      this.runs.update(latestRun.id, { status: "published", published: links });

      return links;
    } finally {
      this.inFlightRunIds.delete(run.id);
    }
  }

  private assertAuthorizedToPublish(run: RunRecord, report: AnalysisReport, jobHash: string): void {
    if (!jobHash || jobHash !== run.payloadHash) {
      throw new AppError({
        code: "PUBLISH_HASH_MISMATCH",
        httpStatus: 409,
        layer: "service:publisher",
        internalMessage: `Publish blocked for run ${run.id}: jobHash=${jobHash} !== run.payloadHash=${run.payloadHash}`,
        publicMessage: "발행 작업 해시가 최신 실행 해시와 일치하지 않아 발행을 차단했습니다",
        projectId: run.projectId,
        runId: run.id,
      });
    }

    if (run.publishTargets !== null) {
      const hashValid = matchesPublishHash(
        {
          title: run.title,
          analysis: report,
          publishTargets: run.publishTargets,
        },
        run.payloadHash,
      );
      if (!hashValid) {
        throw new AppError({
          code: "PUBLISH_CONTENT_TAMPERED",
          httpStatus: 409,
          layer: "service:publisher",
          internalMessage: `Publish blocked for run ${run.id}: stored hash=${run.payloadHash} does not match approved content`,
          publicMessage: "저장된 분석 내용이 승인 해시와 일치하지 않아 발행을 차단했습니다",
          projectId: run.projectId,
          runId: run.id,
        });
      }
    }

    const approval = run.approval;
    const isApprovedState =
      run.status === "approved" || run.status === "publish_uncertain" || run.status === "published";

    if (!approval || approval.status !== "approved" || approval.payloadHash !== run.payloadHash || !isApprovedState) {
      throw new AppError({
        code: "PUBLISH_APPROVAL_REQUIRED",
        httpStatus: 409,
        layer: "service:publisher",
        internalMessage: `Publish blocked for run ${run.id}: run.status=${run.status}, approval.status=${approval?.status ?? "none"}, approval.hash=${approval?.payloadHash ?? "none"}, run.hash=${run.payloadHash}`,
        publicMessage: "승인이 완료되지 않았거나 무효화된 실행 건은 발행할 수 없습니다",
        projectId: run.projectId,
        runId: run.id,
      });
    }
  }
}
