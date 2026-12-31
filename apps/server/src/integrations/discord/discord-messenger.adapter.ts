import { fetchWithTimeout, readErrorSnippet } from "../../common/utils/http.util.js";
import type {
  ApprovalButtonPayload,
  MessengerAdapter,
  MessengerMessage,
  SendMessageResult,
  ThreadMessage,
} from "../integrations.types.js";
import {
  DISCORD_BUTTON_STYLE,
  DISCORD_COMPONENT_TYPE,
  type DiscordActionRow,
  type DiscordApiMessage,
  type DiscordCreateMessageResponse,
  type DiscordMessagePayload,
} from "./discord.types.js";

const DISCORD_API_BASE_URL = "https://discord.com/api/v10";

function buildApprovalActionRow(buttons: ApprovalButtonPayload): DiscordActionRow {
  const { runId, payloadHash } = buttons;

  return {
    type: DISCORD_COMPONENT_TYPE.ACTION_ROW,
    components: [
      {
        type: DISCORD_COMPONENT_TYPE.BUTTON,
        style: DISCORD_BUTTON_STYLE.SUCCESS,
        label: "승인 (Notion·Jira 등록)",
        custom_id: `opsgate:approved:${runId}:${payloadHash}`,
      },
      {
        type: DISCORD_COMPONENT_TYPE.BUTTON,
        style: DISCORD_BUTTON_STYLE.SECONDARY,
        label: "보류",
        custom_id: `opsgate:held:${runId}:${payloadHash}`,
      },
      {
        type: DISCORD_COMPONENT_TYPE.BUTTON,
        style: DISCORD_BUTTON_STYLE.DANGER,
        label: "거부",
        custom_id: `opsgate:rejected:${runId}:${payloadHash}`,
      },
    ],
  };
}

const DISCORD_SNOWFLAKE_PATTERN = /^\d{17,20}$/;
const SIMULATOR_CHANNEL_PLACEHOLDERS = new Set(["admin-console", "demo-channel"]);

function isDiscordSnowflake(value?: string): value is string {
  return Boolean(value && DISCORD_SNOWFLAKE_PATTERN.test(value.trim()));
}

function resolveDiscordTargetChannel(msg: MessengerMessage, defaultChannelId?: string): string {
  const threadId = msg.threadId?.trim();
  const channelId = msg.channelId?.trim();

  if (isDiscordSnowflake(threadId)) {
    return threadId;
  }

  if (isDiscordSnowflake(channelId)) {
    return channelId;
  }

  // Allow fallback to defaultChannelId ONLY for empty or admin/demo simulator placeholders.
  // Never silently reroute an explicitly misconfigured channel ID (e.g. "#pay-ops") to another channel.
  if (channelId && !SIMULATOR_CHANNEL_PLACEHOLDERS.has(channelId)) {
    throw new Error(
      `Invalid Discord channelId '${channelId}': expected a 17-20 digit Snowflake (refusing to silently reroute to default channel)`,
    );
  }

  if (isDiscordSnowflake(defaultChannelId)) {
    return defaultChannelId.trim();
  }

  throw new Error(
    "Discord target channelId is required (provide a valid Snowflake channelId or configure DISCORD_DEFAULT_CHANNEL_ID)",
  );
}

export class DiscordMessengerAdapter implements MessengerAdapter {
  readonly name = "discord";
  readonly isLive = true;

  constructor(
    private readonly botToken: string,
    private readonly defaultChannelId?: string,
  ) {}

  async sendMessage(msg: MessengerMessage): Promise<SendMessageResult> {
    const targetChannel = resolveDiscordTargetChannel(msg, this.defaultChannelId);

    const payload: DiscordMessagePayload = {
      content: msg.content.slice(0, 1950),
    };

    if (msg.imageUrl) {
      payload.embeds = [{ image: { url: msg.imageUrl } }];
    }

    if (msg.approvalButtons) {
      payload.components = [buildApprovalActionRow(msg.approvalButtons)];
    }

    const response = await fetchWithTimeout(`${DISCORD_API_BASE_URL}/channels/${targetChannel}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bot ${this.botToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorSnippet = await readErrorSnippet(response);
      throw new Error(`Discord API ${response.status}: ${errorSnippet}`);
    }

    const data = (await response.json()) as DiscordCreateMessageResponse;

    return { messageId: data.id };
  }

  async readThread(_channelId: string, threadId: string): Promise<ThreadMessage[]> {
    const response = await fetchWithTimeout(`${DISCORD_API_BASE_URL}/channels/${threadId}/messages?limit=50`, {
      headers: { Authorization: `Bot ${this.botToken}` },
    });

    if (!response.ok) {
      const errorSnippet = await readErrorSnippet(response);
      throw new Error(`Discord thread read ${response.status}: ${errorSnippet}`);
    }

    const rows = (await response.json()) as DiscordApiMessage[];

    return rows
      .reverse()
      .filter((row) => Boolean(row.content && row.content.trim().length > 0))
      .map((row) => ({
        author: row.author?.username ?? "unknown",
        content: row.content ?? "",
        timestamp: row.timestamp,
      }));
  }
}
