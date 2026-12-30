import { Controller, Get, Inject } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { getConnectorStatuses } from "../../config/config.loader.js";
import { ConfigService } from "../../config/config.service.js";
import { PricingRulesRepository } from "../../database/repositories/pricing-rules.repository.js";

@ApiTags("System")
@Controller("api")
export class SystemController {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(PricingRulesRepository) private readonly pricingRules: PricingRulesRepository,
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
  @Roles("owner", "approver", "viewer")
  @ApiOperation({ summary: "외부 커넥터(LLM·Discord·Notion·Jira) Live/Mock 연결 상태 조회" })
  connectors() {
    return { connectors: getConnectorStatuses(this.config.value) };
  }

  @Get("pricing-rules")
  @Roles("owner", "approver", "viewer")
  @ApiOperation({ summary: "비용·공수 추정용 기준 단가표 조회" })
  listPricingRules() {
    return { rules: this.pricingRules.list() };
  }
}
