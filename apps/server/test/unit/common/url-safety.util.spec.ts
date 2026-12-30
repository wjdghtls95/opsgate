import { describe, expect, it } from "vitest";
import { assertSafeExternalUrl } from "../../../src/common/utils/url-safety.util.js";

describe("assertSafeExternalUrl", () => {
  it("allows safe external HTTPS URLs and blocks private/loopback/metadata SSRF URLs", () => {
    expect(assertSafeExternalUrl("https://github.com/example/opsgate").hostname).toBe("github.com");

    const blockedUrls = [
      "http://127.0.0.1:3400/api/health",
      "http://localhost/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/internal",
      "http://192.168.1.1/router",
      "http://172.16.0.9/db",
      "http://[::1]:8080/",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "not-a-url",
    ];

    for (const url of blockedUrls) {
      expect(() => assertSafeExternalUrl(url)).toThrow();
    }
  });
});
