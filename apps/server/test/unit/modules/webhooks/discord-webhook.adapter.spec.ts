import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "../../../../src/common/errors/app.error.js";
import { loadConfig } from "../../../../src/config/config.loader.js";
import { ConfigService } from "../../../../src/config/config.service.js";
import type { ErrorLogsRepository } from "../../../../src/database/repositories/error-logs.repository.js";
import type { UsersRepository } from "../../../../src/database/repositories/users.repository.js";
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
    const commitApprovalDecision = vi.fn();
    const inboundApproval = new InboundApprovalService(
      { record: vi.fn() } as unknown as ErrorLogsRepository,
      { findByDiscordUserId: vi.fn(() => null) } as unknown as UsersRepository,
      { commitApprovalDecision, executeQueuedPublish: vi.fn() } as unknown as OpsGateOrchestrator,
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

    expect(commitApprovalDecision).not.toHaveBeenCalled();
  });

  it("fails closed on button clicks when DISCORD_APPROVER_IDS is empty while keeping signed PING alive", () => {
    const keyPair = generateKeyPairSync("ed25519");
    const spki = keyPair.publicKey.export({ format: "der", type: "spki" });
    const publicKeyHex = spki.subarray(spki.length - 32).toString("hex");

    const config = new ConfigService(
      loadConfig({
        NODE_ENV: "test",
        DISCORD_PUBLIC_KEY: publicKeyHex,
        DISCORD_APPROVER_IDS: "",
      }),
    );

    const commitApprovalDecision = vi.fn();
    const inboundApproval = new InboundApprovalService(
      { record: vi.fn() } as unknown as ErrorLogsRepository,
      { findByDiscordUserId: vi.fn(() => null) } as unknown as UsersRepository,
      { commitApprovalDecision, executeQueuedPublish: vi.fn() } as unknown as OpsGateOrchestrator,
    );
    const adapter = new DiscordWebhookAdapter(config, inboundApproval);

    const pingPayload: DiscordInteractionPayload = { type: 1 };
    const signedPing = createSignedPayload(pingPayload, keyPair.privateKey);
    expect(adapter.handleInteraction(signedPing.rawBody, pingPayload, signedPing.signature, signedPing.timestamp)).toEqual({
      type: 1,
    });

    const clickPayload: DiscordInteractionPayload = {
      type: 3,
      member: { user: { id: "123456789012345678", username: "ops-user" } },
      data: { custom_id: "opsgate:approved:run_abc123:0123456789abcdef" },
    };
    const signedClick = createSignedPayload(clickPayload, keyPair.privateKey);
    const res = adapter.handleInteraction(signedClick.rawBody, clickPayload, signedClick.signature, signedClick.timestamp);

    expect(res.data?.content).toContain("DISCORD_APPROVER_IDS");
    expect(res.data?.content).toContain("123456789012345678");
    expect(commitApprovalDecision).not.toHaveBeenCalled();
  });

  it("enforces DISCORD_APPROVER_IDS allowlist, checks linked account role, and commits synchronously before async publish", async () => {
    const keyPair = generateKeyPairSync("ed25519");
    const spki = keyPair.publicKey.export({ format: "der", type: "spki" });
    const publicKeyHex = spki.subarray(spki.length - 32).toString("hex");

    const config = new ConfigService(
      loadConfig({
        NODE_ENV: "test",
        DISCORD_PUBLIC_KEY: publicKeyHex,
        DISCORD_APPROVER_IDS: "111222333444555666, 444555666777888999",
      }),
    );

    const commitApprovalDecision = vi.fn(() => ({
      run: { id: "run_abc123", projectId: "proj_default", analysis: { background: "ok" } },
      publishJobId: "obx_1",
    }));
    const executeQueuedPublish = vi.fn(async () => {});
    const findByDiscordUserId = vi.fn((discordId: string) => {
      if (discordId === "111222333444555666") {
        return {
          id: "usr_demoted",
          email: "viewer@opsgate.local",
          name: "Demoted",
          role: "viewer" as const,
          discordUserId: discordId,
          createdAt: "2026-01-01T00:00:00.000Z",
        };
      }
      if (discordId === "444555666777888999") {
        return {
          id: "usr_approver",
          email: "lead@opsgate.local",
          name: "Lead",
          role: "approver" as const,
          discordUserId: discordId,
          createdAt: "2026-01-01T00:00:00.000Z",
        };
      }
      return null;
    });

    const inboundApproval = new InboundApprovalService(
      { record: vi.fn() } as unknown as ErrorLogsRepository,
      { findByDiscordUserId } as unknown as UsersRepository,
      { commitApprovalDecision, executeQueuedPublish } as unknown as OpsGateOrchestrator,
    );
    const adapter = new DiscordWebhookAdapter(config, inboundApproval);

    // 1) Unauthorized channel member clicks approve -> rejected
    const unauthorizedPayload: DiscordInteractionPayload = {
      type: 3,
      member: { user: { id: "999999999999999999", username: "cs-member" } },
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
    expect(commitApprovalDecision).not.toHaveBeenCalled();

    // 2) User in allowlist whose linked OpsGate account was demoted to viewer -> rejected
    const demotedPayload: DiscordInteractionPayload = {
      type: 3,
      member: { user: { id: "111222333444555666", username: "demoted-user" } },
      data: { custom_id: "opsgate:approved:run_abc123:0123456789abcdef" },
    };
    const demotedSigned = createSignedPayload(demotedPayload, keyPair.privateKey);
    const demotedRes = adapter.handleInteraction(
      demotedSigned.rawBody,
      demotedPayload,
      demotedSigned.signature,
      demotedSigned.timestamp,
    );
    expect(demotedRes.data?.content).toContain("현재 권한(viewer)으로는 승인할 수 없습니다");
    expect(commitApprovalDecision).not.toHaveBeenCalled();

    // 3) Authorized linked approver clicks approve -> committed synchronously & async publish queued
    const authorizedPayload: DiscordInteractionPayload = {
      type: 3,
      member: { user: { id: "444555666777888999", username: "team-lead" } },
      data: { custom_id: "opsgate:approved:run_abc123:0123456789abcdef" },
    };
    const authSigned = createSignedPayload(authorizedPayload, keyPair.privateKey);
    const authRes = adapter.handleInteraction(
      authSigned.rawBody,
      authorizedPayload,
      authSigned.signature,
      authSigned.timestamp,
    );
    expect(authRes.data?.content).toContain("처리가 확정되었습니다");
    expect(commitApprovalDecision).toHaveBeenCalledWith(
      "run_abc123",
      { label: "discord:team-lead(444555666777888999)", userId: "usr_approver" },
      {
        decision: "approved",
        expectedHash: "0123456789abcdef",
        reason: undefined,
      },
    );
    await Promise.resolve();
    expect(executeQueuedPublish).toHaveBeenCalledTimes(1);
  });
});
