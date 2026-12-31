import { Controller, Get, Inject, Query, Req } from "@nestjs/common";
import { ApiCookieAuth, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import { ConnectorCheckTargetSchema } from "@opsgate/shared";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { AppError } from "../../common/errors/app.error.js";
import type { AuthenticatedRequest } from "../../common/types/http.types.js";
import { parseOrThrow } from "../../common/utils/validation.util.js";
import { getConnectorStatuses } from "../../config/config.loader.js";
import { ConfigService } from "../../config/config.service.js";
import { PricingRulesRepository } from "../../database/repositories/pricing-rules.repository.js";
import { ConnectorCheckService } from "./connector-check.service.js";

@ApiTags("System")
@Controller("api")
export class SystemController {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(PricingRulesRepository) private readonly pricingRules: PricingRulesRepository,
    @Inject(ConnectorCheckService) private readonly connectorCheck: ConnectorCheckService,
  ) {}

  @Get("health")
  @ApiOperation({ summary: "서버 상태 헬스 체크 (공개 엔드포인트)" })
  health() {
    return {
      ok: true,
      service: "opsgate",
      env: this.config.value.nodeEnv,
      timestamp: new Date().toISOString(),
    };
  }

  @Get("connectors")
  @Roles("owner", "approver", "developer", "viewer")
  @ApiCookieAuth()
  @ApiQuery({
    name: "target",
    required: false,
    enum: ["all", "llm", "discord", "notion", "jira"],
    description: "비워두면 설정 상태만 조회, 선택하면 해당 커넥터 실시간 핑퐁 연결 테스트 실행 (owner/approver 전용)",
  })
  @ApiOperation({ summary: "외부 커넥터(LLM·Discord·Notion·Jira) 연결 상태 조회 및 실시간 핑퐁 테스트" })
  async connectors(@Req() req: AuthenticatedRequest, @Query("target") rawTarget?: string) {
    const connectors = getConnectorStatuses(this.config.value);

    if (!rawTarget) {
      return { connectors };
    }

    if (!req.user || (req.user.role !== "owner" && req.user.role !== "approver")) {
      throw new AppError({
        code: "FORBIDDEN",
        httpStatus: 403,
        layer: "controller:system",
        internalMessage: `Role ${req.user?.role ?? "unknown"} attempted live connector check`,
        publicMessage: "실시간 연결 테스트는 owner 또는 approver 권한이 필요합니다",
      });
    }

    const target = parseOrThrow(ConnectorCheckTargetSchema, rawTarget, {
      layer: "controller:system",
      publicMessage: "target은 all, llm, discord, notion, jira 중 하나여야 합니다",
    });

    const results = await this.connectorCheck.check(target);

    return {
      ok: results.every((item) => item.ok),
      connectors,
      results,
    };
  }

  @Get("pricing-rules")
  @Roles("owner", "approver", "developer", "viewer")
  @ApiCookieAuth()
  @ApiOperation({ summary: "비용·공수 추정용 기준 단가표 조회" })
  listPricingRules() {
    return { rules: this.pricingRules.list() };
  }
}
