import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../../src/common/utils/password.util.js";

describe("password.util", () => {
  it("hashes and verifies passwords with scrypt and rejects corrupted hashes", () => {
    const hash = hashPassword("StrongPass!2026🔐");

    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("StrongPass!2026🔐", hash)).toBe(true);
    expect(verifyPassword("wrong-pass", hash)).toBe(false);
    expect(verifyPassword("StrongPass!2026🔐", "broken$format")).toBe(false);
    expect(verifyPassword("", hash)).toBe(false);
  });
});
