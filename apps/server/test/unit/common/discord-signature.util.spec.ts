import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyDiscordSignature } from "../../../src/common/utils/discord-signature.util.js";

describe("verifyDiscordSignature", () => {
  it("verifies Ed25519 signature and blocks tampered bodies and >5m replay attacks", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const spki = publicKey.export({ format: "der", type: "spki" });
    const publicKeyHex = spki.subarray(spki.length - 32).toString("hex");

    const nowSec = 1_750_000_000;
    const rawBody = JSON.stringify({ type: 1 });
    const timestamp = String(nowSec);
    const validSignature = sign(null, Buffer.from(timestamp + rawBody, "utf8"), privateKey).toString("hex");

    expect(verifyDiscordSignature(rawBody, validSignature, timestamp, publicKeyHex, nowSec)).toBe(true);
    expect(verifyDiscordSignature('{"type":2}', validSignature, timestamp, publicKeyHex, nowSec)).toBe(false);
    expect(verifyDiscordSignature(rawBody, "00".repeat(64), timestamp, publicKeyHex, nowSec)).toBe(false);

    // 6-minute replay attack rejected even with a mathematically valid signature
    const staleTimestamp = String(nowSec - 360);
    const staleSignature = sign(null, Buffer.from(staleTimestamp + rawBody, "utf8"), privateKey).toString("hex");

    expect(verifyDiscordSignature(rawBody, staleSignature, staleTimestamp, publicKeyHex, nowSec)).toBe(false);
    expect(verifyDiscordSignature(rawBody, validSignature, "not-a-ts", publicKeyHex, nowSec)).toBe(false);
  });
});
