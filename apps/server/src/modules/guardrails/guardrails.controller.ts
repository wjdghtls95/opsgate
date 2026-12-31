import { Body, Controller, Get, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { ApiBody, ApiCookieAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from "@nestjs/swagger";
import {
  CreateGuardrailInputSchema,
  CreateResolutionInputSchema,
  GuardrailStatusSchema,
  RetireGuardrailInputSchema,
  SupersedeGuardrailInputSchema,
} from "@opsgate/shared";
import { Roles } from "../../common/decorators/roles.decorator.js";
import type { AuthenticatedRequest } from "../../common/types/http.types.js";
import { parseOrThrow } from "../../common/utils/validation.util.js";
import {
  CreateGuardrailDto,
  CreateResolutionDto,
  RetireGuardrailDto,
  SupersedeGuardrailDto,
} from "./guardrails.dto.js";
import { GuardrailsService } from "./guardrails.service.js";

@ApiTags("Guardrails & Resolutions")
@ApiCookieAuth()
@Controller("api/guardrails")
export class GuardrailsController {
  constructor(@Inject(GuardrailsService) private readonly guardrails: GuardrailsService) {}

  @Get()
  @Roles("owner", "approver", "developer", "viewer")
  @ApiQuery({ name: "projectId", required: false, description: "대상 프로젝트 ID (기본 proj_default)", example: "proj_default" })
  @ApiQuery({
    name: "status",
    required: false,
    enum: ["draft", "active", "retired"],
    description: "규칙 상태 필터 (선택)",
  })
  @ApiOperation({ summary: "프로젝트별 재발 방지 규칙(Guardrails) 목록 조회" })
  list(@Query("projectId") projectId?: string, @Query("status") statusRaw?: string) {
    const targetProject = projectId?.trim() || "proj_default";
    const status = statusRaw
      ? parseOrThrow(GuardrailStatusSchema, statusRaw, {
          layer: "controller:guardrails",
          publicMessage: "유효하지 않은 규칙 상태 필터입니다 (draft | active | retired)",
        })
      : undefined;

    return { guardrails: this.guardrails.list(targetProject, status) };
  }

  @Get("export")
  @Roles("owner", "developer")
  @ApiQuery({ name: "projectId", required: false, description: "대상 프로젝트 ID (기본 proj_default)", example: "proj_default" })
  @ApiQuery({
    name: "includeSecurity",
    required: false,
    type: Boolean,
    description: "security 카테고리 규칙 포함 여부 (기본 false — 공개 레포 취약점 노출 방지)",
  })
  @ApiOperation({ summary: "확정된 재발 방지 규칙을 코딩 AI용 OPS_GUARDRAILS.md 마크다운으로 내보내기 (owner·developer 전용)" })
  exportMarkdown(@Query("projectId") projectId?: string, @Query("includeSecurity") includeSecurity?: string) {
    const targetProject = projectId?.trim() || "proj_default";
    return this.guardrails.exportMarkdown(targetProject, includeSecurity === "true");
  }

  @Post("resolutions/:runId")
  @Roles("owner", "developer")
  @ApiParam({ name: "runId", description: "해결 기록을 남길 실행(Run) ID", example: "run_example" })
  @ApiBody({ type: CreateResolutionDto })
  @ApiOperation({ summary: "장애·이슈 해결 기록(원인·조치) 저장 및 AI 재발 방지 규칙 초안 생성 (owner·developer 전용)" })
  async recordResolution(
    @Param("runId") runId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ) {
    const input = parseOrThrow(CreateResolutionInputSchema, body, {
      layer: "controller:guardrails",
      publicMessage: "해결 기록 입력값이 올바르지 않습니다 (원인·조치 각 최소 5자)",
      runId,
    });

    return this.guardrails.recordResolution(runId, input, req.user!.id);
  }

  @Post()
  @Roles("owner", "developer")
  @ApiBody({ type: CreateGuardrailDto })
  @ApiOperation({ summary: "재발 방지 규칙 초안(draft) 수동 등록 (owner·developer 전용)" })
  createDraft(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const input = parseOrThrow(CreateGuardrailInputSchema, body, {
      layer: "controller:guardrails",
      publicMessage: "재발 방지 규칙 형식이 올바르지 않습니다 (200자 이하 한 줄, URL·코드블록·셸 명령어 금지)",
    });

    return { guardrail: this.guardrails.createDraft(input, req.user!.id) };
  }

  @Post(":id/activate")
  @Roles("owner")
  @ApiParam({ name: "id", description: "활성화(확정)할 규칙 초안 ID", example: "grd_example" })
  @ApiOperation({ summary: "재발 방지 규칙 초안을 최종 확정(active) — 프로젝트당 최대 20개 (owner 전용)" })
  activate(@Param("id") id: string, @Req() req: AuthenticatedRequest) {
    return this.guardrails.activate(id, req.user!.id);
  }

  @Post(":id/retire")
  @Roles("owner")
  @ApiParam({ name: "id", description: "폐기(retire)할 규칙 ID", example: "grd_example" })
  @ApiBody({ type: RetireGuardrailDto })
  @ApiOperation({ summary: "재발 방지 규칙 폐기(retire) 및 AI 주입 중단 (owner 전용)" })
  retire(@Param("id") id: string, @Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const input = parseOrThrow(RetireGuardrailInputSchema, body, {
      layer: "controller:guardrails",
      publicMessage: "규칙 폐기 사유를 2자 이상 입력해 주세요",
    });

    return this.guardrails.retire(id, req.user!.id, input.reason);
  }

  @Post(":id/supersede")
  @Roles("owner", "developer")
  @ApiParam({ name: "id", description: "대체할 기존 규칙 ID", example: "grd_example" })
  @ApiBody({ type: SupersedeGuardrailDto })
  @ApiOperation({ summary: "기존 규칙을 덮어쓰지 않고 대체 초안(supersedesId 연결) 생성 (owner·developer 전용)" })
  supersede(@Param("id") id: string, @Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const input = parseOrThrow(SupersedeGuardrailInputSchema, body, {
      layer: "controller:guardrails",
      publicMessage: "대체 규칙 문구 형식이 올바르지 않습니다",
    });

    return { guardrail: this.guardrails.supersede(id, input, req.user!.id) };
  }
}
