import { Body, Controller, Get, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { ApiBody, ApiCookieAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from "@nestjs/swagger";
import {
  ApprovalDecisionInputSchema,
  IncomingThreadInputSchema,
  RecordPublishCheckpointInputSchema,
} from "@opsgate/shared";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { AppError } from "../../common/errors/app.error.js";
import type { AuthenticatedRequest } from "../../common/types/http.types.js";
import { parseOrThrow } from "../../common/utils/validation.util.js";
import { RunsRepository } from "../../database/repositories/runs.repository.js";
import { OpsGateOrchestrator } from "../agents/orchestrator.service.js";
import { ApprovalDecisionDto, IngestThreadDto, RecordPublishCheckpointDto } from "./runs.dto.js";

@ApiTags("OpsGate Runs")
@ApiCookieAuth()
@Controller("api/runs")
export class RunsController {
  constructor(
    @Inject(RunsRepository) private readonly runs: RunsRepository,
    @Inject(OpsGateOrchestrator) private readonly orchestrator: OpsGateOrchestrator,
  ) {}

  @Get()
  @Roles("owner", "approver", "developer", "viewer")
  @ApiQuery({
    name: "projectId",
    required: false,
    description: "특정 프로젝트의 실행 목록만 필터링 (비워두면 전체 조회)",
    example: "proj_default",
  })
  @ApiOperation({ summary: "실행 이력 목록 조회 (projectId 격리 필터 지원)" })
  listRuns(@Query("projectId") projectId?: string) {
    return { runs: this.runs.list(projectId?.trim() || undefined) };
  }

  @Get(":id")
  @Roles("owner", "approver", "developer", "viewer")
  @ApiParam({ name: "id", description: "조회할 실행(Run) ID", example: "run_example" })
  @ApiOperation({ summary: "단건 실행 상세 및 승인 원장 조회" })
  getRun(@Param("id") id: string) {
    const run = this.runs.findById(id);

    if (!run) {
      throw new AppError({
        code: "RUN_NOT_FOUND",
        httpStatus: 404,
        layer: "controller:runs",
        internalMessage: `Run not found: ${id}`,
        runId: id,
      });
    }

    return { run };
  }

  @Post("ingest")
  @Roles("owner", "approver")
  @ApiBody({ type: IngestThreadDto })
  @ApiOperation({ summary: "스레드 입력 분석(분류·시각화·요약) 및 승인 대기 등록" })
  async ingest(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const input = parseOrThrow(IncomingThreadInputSchema, body, {
      layer: "controller:runs",
      publicMessage: "스레드 입력 형식이 올바르지 않습니다",
    });

    const run = await this.orchestrator.ingestThread(input, req.user?.id ?? null);

    return { run };
  }

  @Post(":id/approve")
  @Roles("owner", "approver")
  @ApiParam({ name: "id", description: "승인/보류/거부할 실행(Run) ID", example: "run_example" })
  @ApiBody({ type: ApprovalDecisionDto })
  @ApiOperation({ summary: "승인 원장 1클릭 결정(approved/held/rejected) 및 Notion·Jira 등록" })
  async approve(@Param("id") id: string, @Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const input = parseOrThrow(ApprovalDecisionInputSchema, body, {
      layer: "controller:runs",
      publicMessage: "승인 결정 입력 형식이 올바르지 않습니다 (expectedHash 16자리 hex 필수)",
      runId: id,
    });

    const run = await this.orchestrator.decideApproval(
      id,
      {
        label: req.user?.email ?? "unknown",
        userId: req.user?.id ?? null,
      },
      input,
    );

    return { run };
  }

  @Post(":id/publish-checkpoint")
  @Roles("owner", "approver")
  @ApiParam({ name: "id", description: "복구할 실행(Run) ID", example: "run_example" })
  @ApiBody({ type: RecordPublishCheckpointDto })
  @ApiOperation({
    summary: "발행 결과 불명(publish_uncertain) 실행 건에 이미 생성된 Notion URL·Jira 키 기록 및 남은 항목 이어서 발행",
  })
  async recordPublishCheckpoint(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ) {
    const input = parseOrThrow(RecordPublishCheckpointInputSchema, body, {
      layer: "controller:runs",
      publicMessage: "이미 생성된 Notion URL 또는 Jira 티켓 키(예: OPS-101) 형식을 확인해 주세요",
      runId: id,
    });

    const run = await this.orchestrator.recordPublishCheckpoint(id, input, req.user?.email ?? "unknown");

    return { run };
  }
}
