import {
  Inject,
  Injectable,
  Optional,
  type BeforeApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";
import type {
  AnalysisReport,
  ApprovalDecisionInput,
  IncomingThreadInput,
  PublishedLinks,
  PublishTargets,
  RecordPublishCheckpointInput,
  RunRecord,
  TriageResult,
} from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { computePayloadHash } from "../../common/utils/crypto.util.js";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import { isUncertainPublishError } from "../../common/utils/publish-error.util.js";
import { computePublishHash } from "../../common/utils/publish-hash.util.js";
import { assertSafeExternalUrl } from "../../common/utils/url-safety.util.js";
import { ConfigService } from "../../config/config.service.js";
import { ErrorLogsRepository } from "../../database/repositories/error-logs.repository.js";
import { GuardrailsRepository } from "../../database/repositories/guardrails.repository.js";
import { OutboxRepository } from "../../database/repositories/outbox.repository.js";
import { ProjectsRepository } from "../../database/repositories/projects.repository.js";
import { RunsRepository } from "../../database/repositories/runs.repository.js";
import { SqliteClientService } from "../../database/sqlite-client.service.js";
import { AnalystAgent } from "./analyst.agent.js";
import {
  isDeferredShutdownError,
  PublisherService,
  resolveProjectMessengerTarget,
} from "./publisher.service.js";
import { TriageAgent } from "./triage.agent.js";
import { VisualizerAgent } from "./visualizer.agent.js";

const PUBLISH_LEASE_MS = 60_000;
const ORCHESTRATOR_SHUTDOWN_DRAIN_MS = 25_000;

export interface ApprovalActorContext {
  label: string;
  userId?: string | null;
}

export interface CommittedApprovalResult {
  run: RunRecord;
  publishJobId: string | null;
}

@Injectable()
export class OpsGateOrchestrator implements OnModuleInit, BeforeApplicationShutdown {
  private readonly activeExecutions = new Set<Promise<void>>();

  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(SqliteClientService) private readonly sqlite: SqliteClientService,
    @Inject(RunsRepository) private readonly runs: RunsRepository,
    @Inject(ProjectsRepository) private readonly projects: ProjectsRepository,
    @Inject(OutboxRepository) private readonly outbox: OutboxRepository,
    @Inject(GuardrailsRepository) private readonly guardrails: GuardrailsRepository,
    @Inject(TriageAgent) private readonly triage: TriageAgent,
    @Inject(AnalystAgent) private readonly analyst: AnalystAgent,
    @Inject(VisualizerAgent) private readonly visualizer: VisualizerAgent,
    @Inject(PublisherService) private readonly publisher: PublisherService,
    @Optional() @Inject(ErrorLogsRepository) private readonly errorLogs?: ErrorLogsRepository,
  ) {}

  /**
   * Startup crash recovery (Option A):
   * Any run still in `approved` with a persisted `published.inFlightStep` marker was interrupted
   * mid-request by a hard kill (SIGKILL / OOM / power loss). Immediately halt auto-retry in
   * `publish_uncertain` + DLQ so the operator can verify Notion/Jira before resuming.
   */
  onModuleInit(): void {
    const interruptedRuns = this.runs.listApprovedWithInFlightStep();

    for (const run of interruptedRuns) {
      const step = run.published?.inFlightStep;
      const stepDesc = step
        ? `${step.target}${typeof step.itemIndex === "number" ? ` #${step.itemIndex + 1}` : ""} (startedAt=${step.startedAt})`
        : "unknown";
      const reason = `Previous process terminated abruptly mid-publish during ${stepDesc}`;

      this.runs.update(run.id, { status: "publish_uncertain" });

      const publishJobKey = `publish:${run.projectId}:${run.id}:${run.payloadHash}`;
      const existingJob = this.outbox.findByIdempotencyKey(publishJobKey);
      if (existingJob && existingJob.status !== "sent" && existingJob.status !== "dlq") {
        this.outbox.markDeadLetter(existingJob.id, reason);
      }

      try {
        this.errorLogs?.record({
          projectId: run.projectId,
          runId: run.id,
          errorCode: "PUBLISH_OUTCOME_UNCERTAIN",
          httpStatus: 504,
          layer: "service:orchestrator",
          exceptionName: "InterruptedPublishRecovery",
          internalMessage: reason,
        });
      } catch {
        // Never block startup if error logging fails
      }
    }
  }

  beginShutdownDrain(): void {
    this.publisher.beginShutdownDrain();
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.publisher.beginShutdownDrain();

    if (this.activeExecutions.size === 0) {
      return;
    }

    const pending = Promise.allSettled([...this.activeExecutions]);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        pending,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ORCHESTRATOR_SHUTDOWN_DRAIN_MS);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  async ingestThread(
    input: IncomingThreadInput,
    requestedBy?: string | null,
    options?: { skipDedupeCheck?: boolean },
  ): Promise<RunRecord> {
    const normalizedIdempotencyKey = input.idempotencyKey?.trim();
    if (normalizedIdempotencyKey && !options?.skipDedupeCheck) {
      const existing = this.runs.findRecentByDedupeKey(input.projectId, normalizedIdempotencyKey);
      if (existing) {
        return existing;
      }
    }

    const maskedTitle = maskSensitiveData(input.title);
    const triageResult = this.triage.run(input);
    const initialInputHash = computePayloadHash({
      projectId: input.projectId,
      title: maskedTitle,
      messages: input.messages,
      category: triageResult.category,
    });

    const run = this.runs.create({
      projectId: input.projectId,
      source: input.source,
      channelId: input.channelId,
      threadId: input.threadId,
      title: maskedTitle,
      payloadHash: initialInputHash,
      dedupeKey: triageResult.dedupeKey,
      requestedBy: requestedBy ?? null,
      status: "triaged",
    });

    const activeGuardrails = this.guardrails.listActiveForPrompt(run.projectId, triageResult.category);
    const visual = this.visualizer.run(input, triageResult);
    const analysis = await this.analyst.run(input, triageResult, visual, run.id, activeGuardrails);

    // Append explicit AI failure reason to approval reasons when live LLM fell back to rules.
    const effectiveTriage: TriageResult =
      analysis.analysisSource === "fallback_on_error"
        ? {
            ...triageResult,
            requiresHumanApproval: true,
            approvalReasons: [
              ...triageResult.approvalReasons,
              "AI 분석 실패로 고정 규칙 요약으로 대체됨 (사람 확인 필수)",
            ],
          }
        : triageResult;

    const project = this.projects.findById(run.projectId);
    const publishTargets: PublishTargets = {
      notionDatabaseId: project?.notionDatabaseId?.trim() || this.config.value.notionDatabaseId?.trim() || null,
      jiraProjectKey: project?.jiraProjectKey?.trim() || this.config.value.jiraProjectKey?.trim() || null,
    };

    const publishHash = computePublishHash({
      title: run.title,
      analysis,
      publishTargets,
    });

    const analyzedRun = this.runs.update(run.id, {
      status: "analyzed",
      triage: effectiveTriage,
      analysis,
      publishTargets,
      appliedGuardrailIds: activeGuardrails.map((rule) => rule.id),
      payloadHash: publishHash,
    });

    return this.requestHumanApproval(analyzedRun, effectiveTriage, analysis);
  }

  /**
   * Synchronously validates self-approval policy, updates the approval ledger & run status,
   * and enqueues the downstream publish/notification outbox job inside a single SQLite transaction.
   */
  commitApprovalDecision(
    runId: string,
    actor: ApprovalActorContext,
    input: ApprovalDecisionInput,
  ): CommittedApprovalResult {
    return this.sqlite.transaction(() => {
      const existingRun = this.runs.findById(runId);

      if (!existingRun) {
        throw new AppError({
          code: "RUN_NOT_FOUND",
          httpStatus: 404,
          layer: "service:orchestrator",
          internalMessage: `Approval attempted on missing run: ${runId}`,
          runId,
        });
      }

      const selfApproved = this.resolveSelfApprovalPolicy(existingRun, actor, input.decision);

      this.runs.decideApproval({
        runId,
        decision: input.decision,
        actor: actor.label,
        actorId: actor.userId ?? null,
        selfApproved,
        reason: input.reason,
        expectedHash: input.expectedHash,
      });

      const updatedRun = this.runs.findById(runId)!;

      if (input.decision === "approved" && updatedRun.analysis) {
        const publishJobId = this.enqueuePublishJob(updatedRun);
        return { run: updatedRun, publishJobId };
      }

      const safeTitle = maskSensitiveData(updatedRun.title);
      const content =
        input.decision === "held"
          ? `**[OpsGate 보류]** ${safeTitle} (담당: ${actor.label}${input.reason ? `, 사유: ${maskSensitiveData(input.reason)}` : ""})`
          : `**[OpsGate 거부]** ${safeTitle} (담당: ${actor.label}, 사유: ${maskSensitiveData(input.reason ?? "")})`;

      const project = this.projects.findById(updatedRun.projectId);
      const messengerTarget = resolveProjectMessengerTarget(updatedRun, project);

      this.outbox.enqueue({
        projectId: updatedRun.projectId,
        idempotencyKey: `decision-notify:${updatedRun.projectId}:${updatedRun.id}:${input.decision}:${updatedRun.payloadHash}`,
        target: "messenger",
        payload: {
          channelId: messengerTarget.channelId,
          threadId: messengerTarget.threadId,
          content,
        },
      });

      return { run: updatedRun, publishJobId: null };
    });
  }

  async executeQueuedPublish(run: RunRecord, report: AnalysisReport, publishJobId: string): Promise<void> {
    const task = (async () => {
      try {
        await this.publisher.publish(run, report, publishJobId, run.payloadHash);
        this.outbox.markSent(publishJobId);
      } catch (err) {
        if (isDeferredShutdownError(err)) {
          // Graceful shutdown stopped cleanly after saving current progress; release lease for immediate resume on restart.
          this.outbox.releaseForImmediateRetry(publishJobId);
          throw err;
        }

        const message = err instanceof Error ? err.message : String(err);
        if (isUncertainPublishError(err)) {
          this.runs.update(run.id, { status: "publish_uncertain" });
          this.outbox.markDeadLetter(publishJobId, message);
        } else {
          this.outbox.markFailure(publishJobId, message, this.config.value.nodeEnv === "test" ? 0 : undefined);
        }
        throw err;
      }
    })();

    this.activeExecutions.add(task);
    try {
      await task;
    } finally {
      this.activeExecutions.delete(task);
    }
  }

  async decideApproval(
    runId: string,
    actor: string | ApprovalActorContext,
    input: ApprovalDecisionInput,
  ): Promise<RunRecord> {
    const actorContext: ApprovalActorContext = typeof actor === "string" ? { label: actor } : actor;
    const { run, publishJobId } = this.commitApprovalDecision(runId, actorContext, input);

    if (publishJobId && run.analysis) {
      try {
        await this.executeQueuedPublish(run, run.analysis, publishJobId);
      } catch (err) {
        // Approval & any completed checkpoints are safely persisted and outbox is ready for immediate resume on restart.
        if (!isDeferredShutdownError(err)) {
          throw err;
        }
      }
    }

    return this.runs.findById(runId)!;
  }

  /**
   * Escape hatch (Option C-1) for runs halted in `publish_uncertain` after a timeout/gateway failure:
   * records an already-created external Notion URL and/or Jira ticket key into the run checkpoint so
   * PublisherService skips the already-created item and resumes remaining items with zero duplicates.
   */
  async recordPublishCheckpoint(
    runId: string,
    input: RecordPublishCheckpointInput,
    actor = "unknown",
  ): Promise<RunRecord> {
    const { updatedRun, publishJobId } = this.sqlite.transaction(() => {
      const existingRun = this.runs.findById(runId);

      if (!existingRun) {
        throw new AppError({
          code: "RUN_NOT_FOUND",
          httpStatus: 404,
          layer: "service:orchestrator",
          internalMessage: `Publish checkpoint attempted on missing run: ${runId}`,
          runId,
        });
      }

      if (existingRun.status !== "publish_uncertain") {
        throw new AppError({
          code: "RUN_NOT_UNCERTAIN",
          httpStatus: 409,
          layer: "service:orchestrator",
          internalMessage: `Publish checkpoint rejected on run ${runId} with status=${existingRun.status}`,
          publicMessage: `발행 결과 불명(publish_uncertain) 상태의 실행 건만 체크포인트를 수동 기록할 수 있습니다 (현재: ${existingRun.status})`,
          projectId: existingRun.projectId,
          runId,
        });
      }

      if (!existingRun.analysis || existingRun.approval?.status !== "approved") {
        throw new AppError({
          code: "PUBLISH_APPROVAL_REQUIRED",
          httpStatus: 409,
          layer: "service:orchestrator",
          internalMessage: `Publish checkpoint rejected on unapproved run ${runId}`,
          publicMessage: "승인 완료된 실행 건만 발행 체크포인트를 기록할 수 있습니다",
          projectId: existingRun.projectId,
          runId,
        });
      }

      const existingLinks: PublishedLinks = existingRun.published ?? {
        jiraKeys: [],
        jiraUrls: [],
      };
      let notionUrl = existingLinks.notionUrl;
      const jiraKeys = [...(existingLinks.jiraKeys ?? [])];
      const jiraUrls = [...(existingLinks.jiraUrls ?? [])];
      const manualCheckpoints = [...(existingLinks.manualCheckpoints ?? [])];
      const recordedAt = new Date().toISOString();

      if (input.notionUrl) {
        let normalizedNotionUrl: string;
        try {
          normalizedNotionUrl = assertSafeExternalUrl(input.notionUrl).toString();
        } catch (err) {
          throw new AppError({
            code: "INVALID_CHECKPOINT_URL",
            httpStatus: 400,
            layer: "service:orchestrator",
            internalMessage: `Unsafe Notion checkpoint URL on run ${runId}: ${err instanceof Error ? err.message : String(err)}`,
            publicMessage: "안전한 외부 http(s) Notion URL만 기록할 수 있습니다",
            projectId: existingRun.projectId,
            runId,
          });
        }

        if (notionUrl && notionUrl !== normalizedNotionUrl) {
          throw new AppError({
            code: "CHECKPOINT_CONFLICT",
            httpStatus: 409,
            layer: "service:orchestrator",
            internalMessage: `Run ${runId} already has notionUrl recorded`,
            publicMessage: "이미 다른 Notion URL이 체크포인트에 기록되어 있습니다",
            projectId: existingRun.projectId,
            runId,
          });
        }

        notionUrl = normalizedNotionUrl;
        manualCheckpoints.push({
          target: "notion",
          value: normalizedNotionUrl,
          actor,
          recordedAt,
        });
      }

      if (input.jiraKey) {
        const cleanKey = input.jiraKey.trim();

        const expectedProjectKey = existingRun.publishTargets?.jiraProjectKey?.trim();
        if (expectedProjectKey) {
          const enteredPrefix = cleanKey.split("-")[0]?.toUpperCase();
          if (enteredPrefix !== expectedProjectKey.toUpperCase()) {
            throw new AppError({
              code: "CHECKPOINT_PROJECT_MISMATCH",
              httpStatus: 400,
              layer: "service:orchestrator",
              internalMessage: `Jira checkpoint key ${cleanKey} does not match approved project ${expectedProjectKey} on run ${runId}`,
              publicMessage: `입력한 Jira 티켓 키(${cleanKey})가 승인된 프로젝트(${expectedProjectKey})와 일치하지 않습니다`,
              projectId: existingRun.projectId,
              runId,
            });
          }
        }

        if (jiraKeys.includes(cleanKey)) {
          throw new AppError({
            code: "CHECKPOINT_CONFLICT",
            httpStatus: 409,
            layer: "service:orchestrator",
            internalMessage: `Duplicate Jira checkpoint key ${cleanKey} on run ${runId}`,
            publicMessage: `Jira 티켓 키 '${cleanKey}'는 이미 체크포인트에 기록되어 있습니다`,
            projectId: existingRun.projectId,
            runId,
          });
        }

        if (jiraKeys.length >= existingRun.analysis.actionItems.length) {
          throw new AppError({
            code: "CHECKPOINT_EXCEEDS_ITEMS",
            httpStatus: 409,
            layer: "service:orchestrator",
            internalMessage: `Jira checkpoints (${jiraKeys.length}) already match actionItems (${existingRun.analysis.actionItems.length}) for run ${runId}`,
            publicMessage: "모든 액션 아이템에 해당하는 Jira 티켓 키가 이미 기록되어 있습니다",
            projectId: existingRun.projectId,
            runId,
          });
        }

        let resolvedJiraUrl = "";
        if (input.jiraUrl) {
          try {
            resolvedJiraUrl = assertSafeExternalUrl(input.jiraUrl).toString();
          } catch (err) {
            throw new AppError({
              code: "INVALID_CHECKPOINT_URL",
              httpStatus: 400,
              layer: "service:orchestrator",
              internalMessage: `Unsafe Jira checkpoint URL on run ${runId}: ${err instanceof Error ? err.message : String(err)}`,
              publicMessage: "안전한 외부 http(s) Jira URL만 기록할 수 있습니다",
              projectId: existingRun.projectId,
              runId,
            });
          }
        } else if (this.config.value.jiraBaseUrl) {
          resolvedJiraUrl = `${this.config.value.jiraBaseUrl.replace(/\/$/, "")}/browse/${cleanKey}`;
        }

        jiraKeys.push(cleanKey);
        jiraUrls.push(resolvedJiraUrl);
        manualCheckpoints.push({
          target: "jira",
          value: cleanKey,
          actor,
          recordedAt,
        });
      }

      const nextPublished: PublishedLinks = {
        ...existingLinks,
        ...(notionUrl ? { notionUrl } : {}),
        jiraKeys,
        jiraUrls,
        ...(manualCheckpoints.length > 0 ? { manualCheckpoints } : {}),
      };
      delete nextPublished.inFlightStep;

      const saved = this.runs.update(runId, { published: nextPublished });

      let jobId: string | null = null;
      if (input.resumePublish) {
        const key = `publish:${saved.projectId}:${saved.id}:${saved.payloadHash}`;
        const existingJob = this.outbox.findByIdempotencyKey(key);
        if (existingJob) {
          if (existingJob.status === "dlq" || existingJob.status === "failed") {
            this.outbox.requeueDlqJob(existingJob.id);
          }
          this.outbox.claimLease(existingJob.id, PUBLISH_LEASE_MS);
          jobId = existingJob.id;
        } else {
          jobId = this.enqueuePublishJob(saved);
        }
      }

      return { updatedRun: saved, publishJobId: jobId };
    });

    if (publishJobId && updatedRun.analysis) {
      await this.executeQueuedPublish(updatedRun, updatedRun.analysis, publishJobId);
    }

    return this.runs.findById(runId)!;
  }

  private resolveSelfApprovalPolicy(
    run: RunRecord,
    actor: ApprovalActorContext,
    decision: ApprovalDecisionInput["decision"],
  ): boolean | null {
    // Only final approval is subject to self-approval blocking; requesters may always hold or reject their own run.
    if (decision !== "approved") {
      if (actor.userId && run.requestedBy) {
        return actor.userId === run.requestedBy;
      }
      return null;
    }

    const allowSelf = this.config.value.allowSelfApproval;

    if (!allowSelf) {
      if (!run.requestedBy) {
        throw new AppError({
          code: "APPROVAL_REQUESTER_UNKNOWN",
          httpStatus: 409,
          layer: "service:orchestrator",
          internalMessage: `Blocked approval of legacy run ${run.id} with null requested_by while OPSGATE_ALLOW_SELF_APPROVAL=false`,
          publicMessage:
            "요청자 정보가 없는 이전 버전 실행 건입니다. 거부 후 새로운 요청(새 idempotencyKey)으로 다시 등록하거나, 1인 운영 시 OPSGATE_ALLOW_SELF_APPROVAL=true를 설정하세요",
          projectId: run.projectId,
          runId: run.id,
        });
      }

      if (!actor.userId) {
        throw new AppError({
          code: "APPROVAL_ACCOUNT_LINK_REQUIRED",
          httpStatus: 403,
          layer: "service:orchestrator",
          internalMessage: `Blocked approval on run ${run.id} because actor ${actor.label} is not linked to an OpsGate user account`,
          publicMessage:
            "자기 승인 차단 모드에서는 OpsGate 계정에 연결된 승인자만 승인할 수 있습니다 (어드민 계정 관리에서 Discord ID를 연결하세요)",
          projectId: run.projectId,
          runId: run.id,
        });
      }

      if (actor.userId === run.requestedBy) {
        throw new AppError({
          code: "SELF_APPROVAL_FORBIDDEN",
          httpStatus: 403,
          layer: "service:orchestrator",
          internalMessage: `Blocked self-approval by user ${actor.userId} on run ${run.id}`,
          publicMessage:
            "본인이 요청한 실행 건은 직접 승인할 수 없습니다. 다른 승인자에게 요청하거나 1인 운영 시 OPSGATE_ALLOW_SELF_APPROVAL=true를 설정하세요",
          projectId: run.projectId,
          runId: run.id,
        });
      }

      return false;
    }

    if (actor.userId && run.requestedBy) {
      return actor.userId === run.requestedBy;
    }

    return null;
  }

  private enqueuePublishJob(run: RunRecord): string {
    const { job } = this.outbox.enqueue({
      projectId: run.projectId,
      idempotencyKey: `publish:${run.projectId}:${run.id}:${run.payloadHash}`,
      target: "publish",
      payload: {
        runId: run.id,
        payloadHash: run.payloadHash,
      },
      // Visibility lease prevents OutboxWorker from picking up this job while in-flight,
      // yet guarantees automatic recovery if the process crashes before markSent/markFailure.
      initialDelayMs: PUBLISH_LEASE_MS,
    });

    return job.id;
  }

  private requestHumanApproval(
    run: RunRecord,
    triageResult: TriageResult,
    analysis: AnalysisReport,
  ): RunRecord {
    return this.sqlite.transaction(() => {
      this.runs.createApprovalLedger(run.id, run.payloadHash);
      const awaiting = this.runs.update(run.id, { status: "awaiting_approval" });

      const targetSummary = [
        awaiting.publishTargets?.notionDatabaseId ? `Notion(${awaiting.publishTargets.notionDatabaseId.slice(0, 8)}...)` : "Notion(Mock)",
        awaiting.publishTargets?.jiraProjectKey ? `Jira(${awaiting.publishTargets.jiraProjectKey})` : "Jira(Mock)",
      ].join(" · ");

      const safeTitle = maskSensitiveData(awaiting.title);
      const analysisSourceLine =
        analysis.analysisSource === "fallback_on_error"
          ? `**[경고: AI 분석 실패 — 고정 규칙 요약으로 대체됨]** 사유: ${maskSensitiveData(analysis.llmFailureReason ?? "LLM 호출 오류")}`
          : analysis.analysisSource === "rule_demo"
            ? `- 분석 출처: 규칙 데모 (\`${analysis.llmProvider ?? "local-rule-demo"}\`)`
            : analysis.analysisSource === "llm"
              ? `- 분석 출처: AI (\`${analysis.llmProvider ?? "llm"}\`)`
              : null;

      const previewText = [
        `**[OpsGate 검토 요청]** ${safeTitle}`,
        ...(analysisSourceLine ? [analysisSourceLine] : []),
        `- 프로젝트: \`${awaiting.projectId}\` | 분류: \`${triageResult.category}\` | 위험도: **${triageResult.riskLevel.toUpperCase()}**`,
        `- 발행 대상: ${targetSummary} | 해시: \`${awaiting.payloadHash}\``,
        `- 사유: ${triageResult.approvalReasons.join(" / ")}`,
        `- 타당성: \`${analysis.estimate.feasible}\` | 기준 단가 공수: ${analysis.estimate.effortHoursMin}~${analysis.estimate.effortHoursMax}h | 기준 단가 월 비용: ${analysis.estimate.monthlyCostKrwMin.toLocaleString()}~${analysis.estimate.monthlyCostKrwMax.toLocaleString()}원`,
        `- 배경: ${maskSensitiveData(analysis.background).slice(0, 240)}`,
        `- 결정 사항: ${maskSensitiveData(analysis.decisions.join(" / ")).slice(0, 240)}`,
        ...(analysis.risks.length > 0
          ? [`- 리스크: ${maskSensitiveData(analysis.risks.join(" / ")).slice(0, 240)}`]
          : []),
        `- 액션 아이템: ${maskSensitiveData(analysis.actionItems.map((item) => `[${item.priority}/${item.ownerRole}] ${item.title}`).join(" / ")).slice(0, 300)}`,
        `※ 전체 결정·액션 상세·리스크는 어드민 콘솔에서 확인 후 승인하세요.`,
      ].join("\n");

      const project = this.projects.findById(awaiting.projectId);
      const messengerTarget = resolveProjectMessengerTarget(awaiting, project);

      this.outbox.enqueue({
        projectId: awaiting.projectId,
        idempotencyKey: `approval-req:${awaiting.projectId}:${awaiting.id}:${awaiting.payloadHash}`,
        target: "messenger",
        payload: {
          channelId: messengerTarget.channelId,
          threadId: messengerTarget.threadId,
          content: previewText,
          imageUrl: analysis.visual.previewUrl,
          approvalButtons: { runId: awaiting.id, payloadHash: awaiting.payloadHash },
        },
      });

      return this.runs.findById(awaiting.id)!;
    });
  }
}
