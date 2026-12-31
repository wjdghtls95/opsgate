import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscordMessengerAdapter } from "../../../src/integrations/discord/discord-messenger.adapter.js";

describe("DiscordMessengerAdapter", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("falls back to defaultChannelId ONLY for simulator placeholders, uses real snowflakes when present, and rejects invalid channel IDs", async () => {
    const calledUrls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      calledUrls.push(String(url));
      return new Response(JSON.stringify({ id: "msg_123" }), { status: 200 });
    });

    const adapter = new DiscordMessengerAdapter("bot-token-test", "1580825540364075081");

    // Admin simulator sends placeholder -> falls back to defaultChannelId
    await adapter.sendMessage({
      channelId: "admin-console",
      threadId: "thread-1767123456789",
      content: "hello from admin",
    });

    // Real Discord thread snowflake -> targets the exact thread snowflake
    await adapter.sendMessage({
      channelId: "1580825540364075081",
      threadId: "1580999999999999999",
      content: "hello to thread",
    });

    // Explicit invalid channel ID (e.g. "#pay-ops") MUST throw instead of silently posting to another channel
    await expect(
      adapter.sendMessage({
        channelId: "#pay-ops",
        content: "must not leak to global channel",
      }),
    ).rejects.toThrow(/Invalid Discord channelId/);

    expect(calledUrls).toEqual([
      "https://discord.com/api/v10/channels/1580825540364075081/messages",
      "https://discord.com/api/v10/channels/1580999999999999999/messages",
    ]);
  });
});
