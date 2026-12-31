import { Controller, Headers, HttpCode, Inject, Post, Req } from "@nestjs/common";
import { ApiBody, ApiHeader, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { RawBodyRequest } from "../../common/types/http.types.js";
import type { DiscordInteractionPayload, DiscordInteractionResponse } from "../../integrations/discord/discord.types.js";
import { DiscordWebhookAdapter } from "./discord-webhook.adapter.js";
import { DiscordWebhookDto } from "./webhooks.dto.js";

@ApiTags("Webhooks")
@Controller("webhooks")
export class WebhooksController {
  constructor(@Inject(DiscordWebhookAdapter) private readonly discordWebhook: DiscordWebhookAdapter) {}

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
}
