import { Inject, Injectable } from "@nestjs/common";
import type { ApprovalDecision } from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { verifyDiscordSignature } from "../../common/utils/discord-signature.util.js";
import { ConfigService } from "../../config/config.service.js";
import {
  DISCORD_INTERACTION_TYPE,
  DISCORD_MESSAGE_FLAGS,
  DISCORD_RESPONSE_TYPE,
  type DiscordInteractionPayload,
  type DiscordInteractionResponse,
} from "../../integrations/discord/discord.types.js";
import { InboundApprovalService } from "./inbound-approval.service.js";
import type { InboundApprovalAction } from "./inbound-approval.types.js";

const APPROVAL_CUSTOM_ID_PATTERN = /^opsgate:(approved|held|rejected):([a-zA-Z0-9_-]+):([0-9a-f]{16})$/;

@Injectable()
export class DiscordWebhookAdapter {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(InboundApprovalService) private readonly inboundApproval: InboundApprovalService,
  ) {}

  handleInteraction(
    rawBody: string,
    payload: DiscordInteractionPayload,
    signature?: string,
    timestamp?: string,
  ): DiscordInteractionResponse {
    this.assertWebhookEnabledAndSigned(rawBody, signature, timestamp);

    if (payload.type === DISCORD_INTERACTION_TYPE.PING) {
      return { type: DISCORD_RESPONSE_TYPE.PONG };
    }

    if (payload.type === DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT && payload.data?.custom_id) {
      const action = this.parseApprovalAction(payload);

      if (action) {
        const result = this.inboundApproval.dispatch(action);

        return {
          type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            content: result.message,
            flags: DISCORD_MESSAGE_FLAGS.EPHEMERAL,
          },
        };
      }
    }

    return {
      type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
      data: {
        content: "OpsGate 웹훅이 정상 수신되었습니다.",
        flags: DISCORD_MESSAGE_FLAGS.EPHEMERAL,
      },
    };
  }

  private assertWebhookEnabledAndSigned(rawBody: string, signature?: string, timestamp?: string): void {
    const publicKey = this.config.value.discordPublicKey;

    if (!publicKey) {
      throw new AppError({
        code: "DISCORD_WEBHOOK_NOT_CONFIGURED",
        httpStatus: 503,
        layer: "webhook:discord",
        internalMessage: "Discord webhook rejected because DISCORD_PUBLIC_KEY is not configured",
        publicMessage: "Discord webhook is not configured",
      });
    }

    const isValid = verifyDiscordSignature(rawBody, signature, timestamp, publicKey);

    if (!isValid) {
      throw new AppError({
        code: "DISCORD_SIGNATURE_INVALID",
        httpStatus: 401,
        layer: "webhook:discord",
        internalMessage: "Invalid Discord Ed25519 signature or expired replay timestamp",
        publicMessage: "Invalid request signature",
      });
    }
  }

  private parseApprovalAction(payload: DiscordInteractionPayload): InboundApprovalAction | null {
    const customId = payload.data?.custom_id;
    if (!customId) {
      return null;
    }

    const match = APPROVAL_CUSTOM_ID_PATTERN.exec(customId);
    if (!match) {
      return null;
    }

    const discordUser = payload.member?.user ?? payload.user;

    return {
      provider: "discord",
      actorId: discordUser?.id,
      actorName: discordUser?.username ?? "discord-user",
      decision: match[1] as ApprovalDecision,
      runId: match[2],
      expectedHash: match[3],
      allowedApproverIds: this.config.value.discordApproverIds,
    };
  }
}
