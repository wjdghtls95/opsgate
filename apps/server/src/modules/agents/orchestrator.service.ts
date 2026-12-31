import { Inject, Injectable } from "@nestjs/common";
import type { AnalysisReport, ApprovalDecisionInput, IncomingThreadInput, RunRecord, TriageResult } from "@opsgate/shared";
import { computePayloadHash } from "../../common/utils/crypto.util.js";
import { ConfigService } from "../../config/config.service.js";
import { OutboxRepository } from "../../database/repositories/outbox.repository.js";
import { ProjectsRepository } from "../../database/repositories/projects.repository.js";
import { RunsRepository } from "../../database/repositories/runs.repository.js";
import { AnalystAgent } from "./analyst.agent.js";
import { PublisherService, resolveProjectMessengerTarget } from "./publisher.service.js";
import { TriageAgent } from "./triage.agent.js";
import { VisualizerAgent } from "./visualizer.agent.js";

@Injectable()
export class OpsGateOrchestrator {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(RunsRepository) private readonly runs: RunsRepository,
    @Inject(ProjectsRepository) private readonly projects: ProjectsRepository,
    @Inject(OutboxRepository) private readonly outbox: OutboxRepository,
    @Inject(TriageAgent) private readonly triage: TriageAgent,
    @Inject(AnalystAgent) private readonly analyst: AnalystAgent,
    @Inject(VisualizerAgent) private readonly visualizer: VisualizerAgent,
    @Inject(PublisherService) private readonly publisher: PublisherService,
  ) {}

  async ingestThread(input: IncomingThreadInput): Promise<RunRecord> {
    const normalizedIdempotencyKey = input.idempotencyKey?.trim();
    if (normalizedIdempotencyKey) {
      const existing = this.runs.findRecentByDedupeKey(input.projectId, normalizedIdempotencyKey);
      if (existing) {
        return existing;
      }
    }

    const triageResult = this.triage.run(input, this.config.value.autoApproveLowRisk);
    const payloadHash = computePayloadHash({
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
      payloadHash,
      dedupeKey: triageResult.dedupeKey,
      status: "triaged",
    });

    const visual = this.visualizer.run(input, triageResult);
    const analysis = await this.analyst.run(input, triageResult, visual);

    const analyzedRun = this.runs.update(run.id, {
      status: "analyzed",
      triage: triageResult,
      analysis,
    });

    if (triageResult.requiresHumanApproval) {
      return this.requestHumanApproval(analyzedRun, triageResult, analysis);
    }

    await this.executeDurablePublish(analyzedRun, analysis);

    return this.runs.findById(analyzedRun.id)!;
  }

  async decideApproval(runId: string, actor: string, input: ApprovalDecisionInput): Promise<RunRecord> {
    this.runs.decideApproval({
      runId,
      decision: input.decision,
      actor,
      reason: input.reason,
      expectedHash: input.expectedHash,
    });

    const run = this.runs.findById(runId)!;

    if (input.decision === "approved" && run.analysis) {
      await this.executeDurablePublish(run, run.analysis);
    } else {
      const content =
        input.decision === "held"
          ? `⏸️ **[OpsGate 보류]** ${run.title} (담당: ${actor}${input.reason ? `, 사유: ${input.reason}` : ""})`
          : `⛔ **[OpsGate 거부]** ${run.title} (담당: ${actor}, 사유: ${input.reason ?? ""})`;

      const project = this.projects.findById(run.projectId);
      const messengerTarget = resolveProjectMessengerTarget(run, project);

      this.outbox.enqueue({
        projectId: run.projectId,
        idempotencyKey: `decision-notify:${run.projectId}:${run.id}:${input.decision}:${run.payloadHash}`,
        target: "messenger",
        payload: {
          channelId: messengerTarget.channelId,
          threadId: messengerTarget.threadId,
          content,
        },
      });
    }

    return this.runs.findById(runId)!;
  }

  private requestHumanApproval(
    run: RunRecord,
    triageResult: TriageResult,
    analysis: AnalysisReport,
  ): RunRecord {
    this.runs.createApprovalLedger(run.id, run.payloadHash);
    const awaiting = this.runs.update(run.id, { status: "awaiting_approval" });

    const previewText = [
      `🔎 **[OpsGate 검토 요청]** ${awaiting.title}`,
      `- 프로젝트: \`${awaiting.projectId}\` | 분류: \`${triageResult.category}\` | 위험도: **${triageResult.riskLevel.toUpperCase()}**`,
      `- 사유: ${triageResult.approvalReasons.join(" / ")}`,
      `- 타당성: \`${analysis.estimate.feasible}\` | 공수: ${analysis.estimate.effortHoursMin}~${analysis.estimate.effortHoursMax}h | 월 비용: ${analysis.estimate.monthlyCostKrwMin.toLocaleString()}~${analysis.estimate.monthlyCostKrwMax.toLocaleString()}원`,
      `- 배경: ${analysis.background.slice(0, 240)}`,
      `- 액션 아이템: ${analysis.actionItems.map((item) => item.title).join(" / ")}`,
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
  }

  private async executeDurablePublish(run: RunRecord, report: AnalysisReport): Promise<void> {
    const PUBLISH_LEASE_MS = 60_000;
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

    try {
      await this.publisher.publish(run, report, job.id);
      this.outbox.markSent(job.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.outbox.markFailure(job.id, message, this.config.value.nodeEnv === "test" ? 0 : undefined);
      throw err;
    }
  }
}
