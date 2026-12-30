import { Controller, Headers, HttpCode, Inject, Post, Req } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import type { RawBodyRequest } from "../../common/types/http.types.js";
import type { DiscordInteractionPayload, DiscordInteractionResponse } from "../../integrations/discord/discord.types.js";
import { WebhooksService } from "./webhooks.service.js";

@ApiTags("Webhooks")
@Controller("webhooks")
export class WebhooksController {
  constructor(@Inject(WebhooksService) private readonly webhooks: WebhooksService) {}

  @Post("discord")
  @HttpCode(200)
  @ApiOperation({ summary: "Discord Interaction 웹훅 (Ed25519 서명·5분 리플레이 검증 후 즉시 ACK)" })
  handleDiscord(
    @Req() req: RawBodyRequest,
    @Headers("x-signature-ed25519") signature?: string,
    @Headers("x-signature-timestamp") timestamp?: string,
  ): DiscordInteractionResponse {
    const rawBody = req.rawBody ? req.rawBody.toString("utf8") : JSON.stringify(req.body ?? {});
    const payload = (req.body ?? {}) as DiscordInteractionPayload;

    return this.webhooks.handleDiscordInteraction(rawBody, payload, signature, timestamp);
  }
}
