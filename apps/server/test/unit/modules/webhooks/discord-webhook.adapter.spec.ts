import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "../../../../src/common/errors/app.error.js";
import { loadConfig } from "../../../../src/config/config.loader.js";
import { ConfigService } from "../../../../src/config/config.service.js";
import type { ErrorLogsRepository } from "../../../../src/database/repositories/error-logs.repository.js";
import type { DiscordInteractionPayload } from "../../../../src/integrations/discord/discord.types.js";
import type { OpsGateOrchestrator } from "../../../../src/modules/agents/orchestrator.service.js";
import { DiscordWebhookAdapter } from "../../../../src/modules/webhooks/discord-webhook.adapter.js";
import { InboundApprovalService } from "../../../../src/modules/webhooks/inbound-approval.service.js";

function createSignedPayload(payload: DiscordInteractionPayload, privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]) {
  const rawBody = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = sign(null, Buffer.from(timestamp + rawBody, "utf8"), privateKey).toString("hex");
  return { rawBody, timestamp, signature };
}

describe("DiscordWebhookAdapter + InboundApprovalService", () => {
  it("fails closed with 503 when DISCORD_PUBLIC_KEY is unset (blocks unauthenticated approval bypass)", () => {
    const config = new ConfigService(loadConfig({ NODE_ENV: "production", DISCORD_PUBLIC_KEY: "" }));
    const decideApproval = vi.fn();
    const inboundApproval = new InboundApprovalService(
      { record: vi.fn() } as unknown as ErrorLogsRepository,
      { decideApproval } as unknown as OpsGateOrchestrator,
    );
    const adapter = new DiscordWebhookAdapter(config, inboundApproval);

    const payload: DiscordInteractionPayload = {
      type: 3,
      member: { user: { id: "999", username: "viewer" } },
      data: { custom_id: "opsgate:approved:run_abc123:0123456789abcdef" },
    };

    try {
      adapter.handleInteraction(JSON.stringify(payload), payload);
      expect.unreachable("Expected 503 AppError when DISCORD_PUBLIC_KEY is missing");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).httpStatus).toBe(503);
      expect((err as AppError).code).toBe("DISCORD_WEBHOOK_NOT_CONFIGURED");
    }

    expect(decideApproval).not.toHaveBeenCalled();
  });

  it("enforces optional DISCORD_APPROVER_IDS allowlist on signed button clicks", async () => {
    const keyPair = generateKeyPairSync("ed25519");
    const spki = keyPair.publicKey.export({ format: "der", type: "spki" });
    const publicKeyHex = spki.subarray(spki.length - 32).toString("hex");

    const config = new ConfigService(
      loadConfig({
        NODE_ENV: "test",
        DISCORD_PUBLIC_KEY: publicKeyHex,
        DISCORD_APPROVER_IDS: "111222333, 444555666",
      }),
    );

    const decideApproval = vi.fn(async () => ({}));
    const inboundApproval = new InboundApprovalService(
      { record: vi.fn() } as unknown as ErrorLogsRepository,
      { decideApproval } as unknown as OpsGateOrchestrator,
    );
    const adapter = new DiscordWebhookAdapter(config, inboundApproval);

    // Unauthorized channel member clicks approve -> ephemeral rejection, orchestrator never called
    const unauthorizedPayload: DiscordInteractionPayload = {
      type: 3,
      member: { user: { id: "999999999", username: "cs-member" } },
      data: { custom_id: "opsgate:approved:run_abc123:0123456789abcdef" },
    };
    const unauthSigned = createSignedPayload(unauthorizedPayload, keyPair.privateKey);
    const unauthRes = adapter.handleInteraction(
      unauthSigned.rawBody,
      unauthorizedPayload,
      unauthSigned.signature,
      unauthSigned.timestamp,
    );
    expect(unauthRes.data?.content).toContain("승인 권한이 없는 계정입니다");
    await Promise.resolve();
    expect(decideApproval).not.toHaveBeenCalled();

    // Authorized approver clicks approve -> accepted and dispatched to orchestrator
    const authorizedPayload: DiscordInteractionPayload = {
      type: 3,
      member: { user: { id: "444555666", username: "team-lead" } },
      data: { custom_id: "opsgate:approved:run_abc123:0123456789abcdef" },
    };
    const authSigned = createSignedPayload(authorizedPayload, keyPair.privateKey);
    const authRes = adapter.handleInteraction(
      authSigned.rawBody,
      authorizedPayload,
      authSigned.signature,
      authSigned.timestamp,
    );
    expect(authRes.data?.content).toContain("요청을 접수했습니다");
    await Promise.resolve();
    expect(decideApproval).toHaveBeenCalledWith("run_abc123", "discord:team-lead", {
      decision: "approved",
      expectedHash: "0123456789abcdef",
      reason: undefined,
    });
  });
});
