import { createHash } from "node:crypto";

export function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function computePayloadHash(payload: unknown): string {
  return sha256Hex(JSON.stringify(payload)).slice(0, 16);
}
