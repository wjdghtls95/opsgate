import { Controller, Get, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { OutboxRepository } from "../../database/repositories/outbox.repository.js";
import { OutboxWorker } from "./outbox.worker.js";

@ApiTags("Outbox & DLQ")
@Controller("api/outbox")
export class OutboxController {
  constructor(
    @Inject(OutboxRepository) private readonly outbox: OutboxRepository,
    @Inject(OutboxWorker) private readonly worker: OutboxWorker,
  ) {}

  @Get()
  @Roles("owner", "approver", "viewer")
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
  @ApiOperation({ summary: "실패 또는 DLQ Outbox 작업 재큐잉 및 즉시 재발송" })
  async retry(@Param("id") id: string) {
    const job = this.outbox.requeueDlqJob(id);
    const summary = await this.worker.processDueJobs();

    return { job, summary };
  }
}
