import { Controller, Headers, HttpCode, Inject, Post, Query, Req, Res } from "@nestjs/common";
import { ApiBody, ApiHeader, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import type { AlertWebhookResponse } from "@opsgate/shared";
import type { Response } from "express";
import { AppError } from "../../common/errors/app.error.js";
import type { RawBodyRequest } from "../../common/types/http.types.js";
import type {
  DiscordInteractionPayload,
  DiscordInteractionResponse,
} from "../../integrations/discord/discord.types.js";
import { AlertWebhookService } from "./alert-webhook.service.js";
import { DiscordWebhookAdapter } from "./discord-webhook.adapter.js";
import { AlertWebhookDto, DiscordWebhookDto } from "./webhooks.dto.js";

@ApiTags("Webhooks")
@Controller("webhooks")
export class WebhooksController {
  constructor(
    @Inject(DiscordWebhookAdapter) private readonly discordWebhook: DiscordWebhookAdapter,
    @Inject(AlertWebhookService) private readonly alertWebhook: AlertWebhookService,
  ) {}

  @Post("discord")
  @HttpCode(200)
  @ApiHeader({
    name: "x-signature-ed25519",
    required: true,
    description: "Discord Ed25519 요청 서명 (hex)",
  })
  @ApiHeader({
    name: "x-signature-timestamp",
    required: true,
    description: "Discord 요청 UNIX 타임스탬프 (5분 초과 시 리플레이 차단)",
  })
  @ApiBody({ type: DiscordWebhookDto })
  @ApiOperation({ summary: "Discord Interaction 웹훅 (Ed25519 서명·5분 리플레이 검증 후 즉시 ACK)" })
  handleDiscord(
    @Req() req: RawBodyRequest,
    @Headers("x-signature-ed25519") signature?: string,
    @Headers("x-signature-timestamp") timestamp?: string,
  ): DiscordInteractionResponse {
    const rawBody = req.rawBody ? req.rawBody.toString("utf8") : JSON.stringify(req.body ?? {});
    const payload = (req.body ?? {}) as DiscordInteractionPayload;

    return this.discordWebhook.handleInteraction(rawBody, payload, signature, timestamp);
  }

  @Post("alerts")
  @HttpCode(200)
  @ApiHeader({
    name: "authorization",
    required: false,
    description: "Bearer <OPSGATE_ALERT_WEBHOOK_SECRET> (또는 x-opsgate-webhook-secret / x-opsgate-signature)",
  })
  @ApiHeader({
    name: "x-opsgate-signature",
    required: false,
    description: "HMAC-SHA256 요청 서명 (형식: sha256=<64-hex>)",
  })
  @ApiQuery({
    name: "project",
    required: false,
    description: "대상 프로젝트 ID 또는 slug (미지정 시 페이로드 라벨 또는 기본 프로젝트)",
  })
  @ApiBody({ type: AlertWebhookDto })
  @ApiOperation({
    summary: "운영 알람 수신 웹훅 (Alertmanager v4 · 범용/인프라 감지기 JSON 지원, Fail-Closed 인증 + 중복 방지)",
  })
  async handleAlerts(
    @Req() req: RawBodyRequest,
    @Res({ passthrough: true }) res: Response,
    @Headers("authorization") authorization?: string,
    @Headers("x-opsgate-webhook-secret") webhookSecret?: string,
    @Headers("x-opsgate-signature") signature?: string,
    @Query("project") project?: string,
  ): Promise<AlertWebhookResponse> {
    const rawBody = req.rawBody ? req.rawBody.toString("utf8") : JSON.stringify(req.body ?? {});
    try {
      return await this.alertWebhook.handleAlertWebhook(
        rawBody,
        req.body,
        { authorization, webhookSecret, signature },
        project,
      );
    } catch (err) {
      if (err instanceof AppError && err.code === "ALERT_WEBHOOK_RATE_LIMITED") {
        res.setHeader("Retry-After", "60");
      }
      throw err;
    }
  }
}
