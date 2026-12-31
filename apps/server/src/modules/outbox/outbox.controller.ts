import { Controller, Get, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiCookieAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from "@nestjs/swagger";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { OutboxRepository } from "../../database/repositories/outbox.repository.js";
import { OutboxWorker } from "./outbox.worker.js";

@ApiTags("Outbox & DLQ")
@ApiCookieAuth()
@Controller("api/outbox")
export class OutboxController {
  constructor(
    @Inject(OutboxRepository) private readonly outbox: OutboxRepository,
    @Inject(OutboxWorker) private readonly worker: OutboxWorker,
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
    const job = this.outbox.requeueDlqJob(id);
    const summary = await this.worker.processDueJobs();

    return { job, summary };
  }
}
