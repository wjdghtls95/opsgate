import { Inject, Injectable } from "@nestjs/common";
import type { ApprovalDecision } from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { verifyDiscordSignature } from "../../common/utils/discord-signature.util.js";
import { ConfigService } from "../../config/config.service.js";
import { ErrorLogsRepository } from "../../database/repositories/error-logs.repository.js";
import {
  DISCORD_INTERACTION_TYPE,
  DISCORD_MESSAGE_FLAGS,
  DISCORD_RESPONSE_TYPE,
  type DiscordInteractionPayload,
  type DiscordInteractionResponse,
} from "../../integrations/discord/discord.types.js";
import { OpsGateOrchestrator } from "../agents/orchestrator.service.js";

const APPROVAL_CUSTOM_ID_PATTERN = /^opsgate:(approved|held|rejected):([a-zA-Z0-9_-]+):([0-9a-f]{16})$/;

interface ParsedApprovalAction {
  decision: ApprovalDecision;
  runId: string;
  expectedHash: string;
}

@Injectable()
export class WebhooksService {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(ErrorLogsRepository) private readonly errorLogs: ErrorLogsRepository,
    @Inject(OpsGateOrchestrator) private readonly orchestrator: OpsGateOrchestrator,
  ) {}

  handleDiscordInteraction(
    rawBody: string,
    payload: DiscordInteractionPayload,
    signature?: string,
    timestamp?: string,
  ): DiscordInteractionResponse {
    this.assertValidDiscordSignature(rawBody, signature, timestamp);

    if (payload.type === DISCORD_INTERACTION_TYPE.PING) {
      return { type: DISCORD_RESPONSE_TYPE.PONG };
    }

    if (payload.type === DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT && payload.data?.custom_id) {
      const action = this.parseApprovalCustomId(payload.data.custom_id);

      if (action) {
        const actor = payload.member?.user?.username ?? payload.user?.username ?? "discord-user";
        this.dispatchApprovalAsync(action, actor);

        return {
          type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            content: `OpsGate: \`${action.runId}\` 건의 **${action.decision}** 요청을 접수했습니다. 처리 완료 시 스레드로 회신합니다.`,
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

  private assertValidDiscordSignature(rawBody: string, signature?: string, timestamp?: string): void {
    const publicKey = this.config.value.discordPublicKey;

    if (!publicKey) {
      return;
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

  private parseApprovalCustomId(customId: string): ParsedApprovalAction | null {
    const match = APPROVAL_CUSTOM_ID_PATTERN.exec(customId);

    if (!match) {
      return null;
    }

    return {
      decision: match[1] as ApprovalDecision,
      runId: match[2],
      expectedHash: match[3],
    };
  }

  private dispatchApprovalAsync(action: ParsedApprovalAction, actor: string): void {
    // Trigger asynchronously so Discord receives ACK well under its 3-second deadline
    queueMicrotask(() => {
      void this.orchestrator
        .decideApproval(action.runId, `discord:${actor}`, {
          decision: action.decision,
          expectedHash: action.expectedHash,
          reason: action.decision === "rejected" ? "Discord 버튼으로 거부됨" : undefined,
        })
        .catch((err: unknown) => {
          this.errorLogs.record({
            runId: action.runId,
            errorCode: "DISCORD_APPROVAL_FAILED",
            httpStatus: 500,
            layer: "webhook:discord",
            exceptionName: err instanceof Error ? err.name : "Error",
            internalMessage: err instanceof Error ? err.message : String(err),
            stackTrace: err instanceof Error ? err.stack ?? null : null,
          });
        });
    });
  }
}
