import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const KEY_LEN = 64;
const MIN_SCRYPT_COST = 1024;
const PROD_SCRYPT_COST = 16384;

function getScryptCost(): number {
  const isTestEnv = process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);
  return isTestEnv ? MIN_SCRYPT_COST : PROD_SCRYPT_COST;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const cost = getScryptCost();
  const derivedHex = scryptSync(password, salt, KEY_LEN, { N: cost, r: 8, p: 1 }).toString("hex");

  return `scrypt$${cost}$${salt}$${derivedHex}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split("$");

  if (parts.length !== 4 || parts[0] !== "scrypt") {
    return false;
  }

  const cost = Number(parts[1]);
  const salt = parts[2];
  const expectedHex = parts[3];

  if (!Number.isInteger(cost) || cost < MIN_SCRYPT_COST || !salt || !expectedHex) {
    return false;
  }

  try {
    const actual = scryptSync(password, salt, KEY_LEN, { N: cost, r: 8, p: 1 });
    const expected = Buffer.from(expectedHex, "hex");

    if (actual.length !== expected.length) {
      return false;
    }

    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
