import { Inject, Injectable } from "@nestjs/common";
import type {
  AnalysisReport,
  ApprovalDecisionInput,
  IncomingThreadInput,
  PublishTargets,
  RunRecord,
  TriageResult,
} from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { computePayloadHash } from "../../common/utils/crypto.util.js";
import { computePublishHash } from "../../common/utils/publish-hash.util.js";
import { ConfigService } from "../../config/config.service.js";
import { GuardrailsRepository } from "../../database/repositories/guardrails.repository.js";
import { OutboxRepository } from "../../database/repositories/outbox.repository.js";
import { ProjectsRepository } from "../../database/repositories/projects.repository.js";
import { RunsRepository } from "../../database/repositories/runs.repository.js";
import { SqliteClientService } from "../../database/sqlite-client.service.js";
import { AnalystAgent } from "./analyst.agent.js";
import { PublisherService, resolveProjectMessengerTarget } from "./publisher.service.js";
import { TriageAgent } from "./triage.agent.js";
import { VisualizerAgent } from "./visualizer.agent.js";

const PUBLISH_LEASE_MS = 60_000;

export interface ApprovalActorContext {
  label: string;
  userId?: string | null;
}

export interface CommittedApprovalResult {
  run: RunRecord;
  publishJobId: string | null;
}

@Injectable()
export class OpsGateOrchestrator {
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
  ) {}

  async ingestThread(input: IncomingThreadInput, requestedBy?: string | null): Promise<RunRecord> {
    const normalizedIdempotencyKey = input.idempotencyKey?.trim();
    if (normalizedIdempotencyKey) {
      const existing = this.runs.findRecentByDedupeKey(input.projectId, normalizedIdempotencyKey);
      if (existing) {
        return existing;
      }
    }

    const triageResult = this.triage.run(input, this.config.value.autoApproveLowRisk);
    const initialInputHash = computePayloadHash({
      projectId: input.projectId,
      title: input.title,
      messages: input.messages,
      category: triageResult.category,
    });

    const run = this.runs.create({
      projectId: input.projectId,
      source: input.source,
      channelId: input.channelId,
      threadId: input.threadId,
      title: input.title,
      payloadHash: initialInputHash,
      dedupeKey: triageResult.dedupeKey,
      requestedBy: requestedBy ?? null,
      status: "triaged",
    });

    const activeGuardrails = this.guardrails.listActiveForPrompt(run.projectId, triageResult.category);
    const visual = this.visualizer.run(input, triageResult);
    const analysis = await this.analyst.run(input, triageResult, visual, run.id, activeGuardrails);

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
      triage: triageResult,
      analysis,
      publishTargets,
      appliedGuardrailIds: activeGuardrails.map((rule) => rule.id),
      payloadHash: publishHash,
    });

    if (triageResult.requiresHumanApproval) {
      return this.requestHumanApproval(analyzedRun, triageResult, analysis);
    }

    const publishJobId = this.enqueuePublishJob(analyzedRun);
    await this.executeQueuedPublish(analyzedRun, analysis, publishJobId);

    return this.runs.findById(analyzedRun.id)!;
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

      const content =
        input.decision === "held"
          ? `⏸️ **[OpsGate 보류]** ${updatedRun.title} (담당: ${actor.label}${input.reason ? `, 사유: ${input.reason}` : ""})`
          : `⛔ **[OpsGate 거부]** ${updatedRun.title} (담당: ${actor.label}, 사유: ${input.reason ?? ""})`;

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
    try {
      await this.publisher.publish(run, report, publishJobId, run.payloadHash);
      this.outbox.markSent(publishJobId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.outbox.markFailure(publishJobId, message, this.config.value.nodeEnv === "test" ? 0 : undefined);
      throw err;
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
      await this.executeQueuedPublish(run, run.analysis, publishJobId);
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

      const previewText = [
        `🔎 **[OpsGate 검토 요청]** ${awaiting.title}`,
        `- 프로젝트: \`${awaiting.projectId}\` | 분류: \`${triageResult.category}\` | 위험도: **${triageResult.riskLevel.toUpperCase()}**`,
        `- 발행 대상: ${targetSummary} | 해시: \`${awaiting.payloadHash}\``,
        `- 사유: ${triageResult.approvalReasons.join(" / ")}`,
        `- 타당성: \`${analysis.estimate.feasible}\` | 공수: ${analysis.estimate.effortHoursMin}~${analysis.estimate.effortHoursMax}h | 월 비용: ${analysis.estimate.monthlyCostKrwMin.toLocaleString()}~${analysis.estimate.monthlyCostKrwMax.toLocaleString()}원`,
        `- 배경: ${analysis.background.slice(0, 240)}`,
        `- 결정 사항: ${analysis.decisions.join(" / ").slice(0, 240)}`,
        `- 액션 아이템: ${analysis.actionItems.map((item) => `[${item.priority}/${item.ownerRole}] ${item.title}`).join(" / ").slice(0, 300)}`,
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
