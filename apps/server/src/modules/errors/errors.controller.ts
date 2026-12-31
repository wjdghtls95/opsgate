import { Controller, Get, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiCookieAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from "@nestjs/swagger";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { AppError } from "../../common/errors/app.error.js";
import { ErrorLogsRepository } from "../../database/repositories/error-logs.repository.js";

@ApiTags("Error Diagnostics")
@ApiCookieAuth()
@Controller("api/errors")
@Roles("owner", "approver")
export class ErrorsController {
  constructor(@Inject(ErrorLogsRepository) private readonly errorLogs: ErrorLogsRepository) {}

  @Get()
  @ApiQuery({
    name: "projectId",
    required: false,
    description: "특정 프로젝트의 에러 로그만 필터링 (비워두면 전체 조회)",
    example: "proj_default",
  })
  @ApiOperation({ summary: "내부 에러 진단 로그 목록 조회 (어드민 전용, 대외 404/500 원본 원인 추적)" })
  list(@Query("projectId") projectId?: string) {
    return { errors: this.errorLogs.list(projectId?.trim() || undefined) };
  }

  @Get("trace/:traceId")
  @ApiParam({ name: "traceId", description: "대외 응답으로 반환된 traceId", example: "trc_example" })
  @ApiOperation({ summary: "traceId 기준 단건 에러 상세·스택트레이스 조회 (owner/approver 전용)" })
  getByTrace(@Param("traceId") traceId: string) {
    const found = this.errorLogs.findByTraceId(traceId);

    if (!found) {
      throw new AppError({
        code: "ERROR_LOG_NOT_FOUND",
        httpStatus: 404,
        layer: "controller:errors",
        internalMessage: `Error log not found for traceId=${traceId}`,
      });
    }

    return { errorLog: found };
  }

  @Post(":id/resolve")
  @ApiParam({ name: "id", description: "해결 처리할 에러 로그 ID", example: "err_example" })
  @ApiOperation({ summary: "내부 에러 진단 항목 해결 처리" })
  resolve(@Param("id") id: string) {
    return { errorLog: this.errorLogs.resolve(id) };
  }
}
