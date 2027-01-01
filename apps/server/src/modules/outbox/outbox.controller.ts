import { Controller, Get, Inject, Optional, Param, Post, Query } from "@nestjs/common";
import { ApiCookieAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from "@nestjs/swagger";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { AppError } from "../../common/errors/app.error.js";
import { OutboxRepository } from "../../database/repositories/outbox.repository.js";
import { RunsRepository } from "../../database/repositories/runs.repository.js";
import { PublisherService } from "../agents/publisher.service.js";
import { OutboxWorker } from "./outbox.worker.js";

@ApiTags("Outbox & DLQ")
@ApiCookieAuth()
@Controller("api/outbox")
export class OutboxController {
  constructor(
    @Inject(OutboxRepository) private readonly outbox: OutboxRepository,
    @Inject(OutboxWorker) private readonly worker: OutboxWorker,
    @Optional() @Inject(RunsRepository) private readonly runs?: RunsRepository,
    @Optional() @Inject(PublisherService) private readonly publisher?: PublisherService,
  ) {}

  @Get()
  @Roles("owner", "approver", "developer", "viewer")
  @ApiQuery({
    name: "projectId",
    required: false,
    description: "특정 프로젝트의 Outbox 작업만 필터링 (비워두면 전체 조회)",
    example: "proj_default",
  })
  @ApiOperation({ summary: "알림 Outbox 큐 및 DLQ 작업 목록 조회" })
  list(@Query("projectId") projectId?: string) {
    return { jobs: this.outbox.list(projectId?.trim() || undefined) };
  }

  @Post("process")
  @Roles("owner", "approver")
  @ApiOperation({ summary: "발송 대기 중인 Outbox 작업 즉시 처리" })
  async processNow() {
    const summary = await this.worker.processDueJobs();
    return { summary };
  }

  @Post(":id/retry")
  @Roles("owner", "approver")
  @ApiParam({ name: "id", description: "재시도할 Outbox 작업 ID", example: "out_example" })
  @ApiOperation({ summary: "실패 또는 DLQ Outbox 작업 재큐잉 및 즉시 재발송" })
  async retry(@Param("id") id: string) {
    const existing = this.outbox.list(undefined, 500).find((entry) => entry.id === id);
    if (existing?.target === "publish" && this.publisher) {
      try {
        const payload = JSON.parse(existing.payloadJson) as { runId?: string };
        if (payload.runId && this.publisher.isPublishing(payload.runId)) {
          throw new AppError({
            code: "PUBLISH_ALREADY_IN_PROGRESS",
            httpStatus: 409,
            layer: "controller:outbox",
            internalMessage: `Rejected manual retry for outbox job ${id}: run ${payload.runId} is currently publishing`,
            publicMessage: "현재 발행이 진행 중인 실행 건입니다. 잠시 후 다시 확인해 주세요",
            projectId: existing.projectId,
            runId: payload.runId,
          });
        }
      } catch (err) {
        if (err instanceof AppError) {
          throw err;
        }
      }
    }

    const job = this.outbox.requeueDlqJob(id);

    // Human explicitly confirmed non-creation before manual retry -> clear any stale inFlightStep marker.
    if (job.target === "publish" && this.runs) {
      try {
        const payload = JSON.parse(job.payloadJson) as { runId?: string };
        if (payload.runId) {
          const run = this.runs.findById(payload.runId);
          if (run?.published?.inFlightStep) {
            const cleanedPublished = { ...run.published };
            delete cleanedPublished.inFlightStep;
            this.runs.update(run.id, { published: cleanedPublished });
          }
        }
      } catch {
        // Ignore malformed payload; worker will handle it cleanly
      }
    }

    const summary = await this.worker.processDueJobs();

    return { job, summary };
  }
}
