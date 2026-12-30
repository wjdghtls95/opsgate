import { createPublicKey, verify } from "node:crypto";

const MAX_REPLAY_SKEW_SECONDS = 300;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/**
 * Verifies a Discord Interaction Ed25519 signature against the raw body
 * BEFORE JSON parsing, including 5-minute timestamp replay protection.
 */
export function verifyDiscordSignature(
  rawBody: string,
  signatureHex: string | undefined,
  timestamp: string | undefined,
  publicKeyHex: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!signatureHex || !timestamp) {
    return false;
  }

  if (!/^\d{9,12}$/.test(timestamp)) {
    return false;
  }

  if (Math.abs(nowSeconds - Number(timestamp)) > MAX_REPLAY_SKEW_SECONDS) {
    return false;
  }

  if (!/^[0-9a-f]{128}$/i.test(signatureHex) || !/^[0-9a-f]{64}$/i.test(publicKeyHex)) {
    return false;
  }

  try {
    const publicKeyDer = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKeyHex, "hex")]);
    const keyObject = createPublicKey({ key: publicKeyDer, format: "der", type: "spki" });
    const signedPayload = Buffer.from(timestamp + rawBody, "utf8");
    const signatureBuffer = Buffer.from(signatureHex, "hex");

    return verify(null, signedPayload, keyObject, signatureBuffer);
  } catch {
    return false;
  }
}
