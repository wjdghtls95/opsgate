import { describe, expect, it } from "vitest";
import { maskSensitiveData } from "../../../src/common/utils/masking.util.js";

describe("maskSensitiveData", () => {
  it("masks API secrets, phone numbers, emails, and RRNs cleanly", () => {
    const raw =
      "고객 연락처 010-9876-5432, 이메일 user@example.com, 주민번호 950101-1234567, 키 sk-ant-api03-abcdef1234567890, ghp_1234567890abcdefghij";
    const masked = maskSensitiveData(raw);

    expect(masked).not.toContain("010-9876-5432");
    expect(masked).not.toContain("user@example.com");
    expect(masked).not.toContain("950101-1234567");
    expect(masked).not.toContain("sk-ant-api03");
    expect(masked).not.toContain("ghp_1234567890");
    expect(masked).toContain("[MASKED_PHONE]");
    expect(masked).toContain("[MASKED_EMAIL]");
    expect(masked).toContain("[MASKED_RRN]");
    expect(masked).toContain("[MASKED_SECRET]");
  });
});
