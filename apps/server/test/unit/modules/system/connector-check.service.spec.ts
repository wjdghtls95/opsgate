import { describe, expect, it } from "vitest";
import { loadConfig } from "../../../../src/config/config.loader.js";
import { ConfigService } from "../../../../src/config/config.service.js";
import { RuleFallbackLlmProvider } from "../../../../src/integrations/anthropic/anthropic-llm.provider.js";
import type { LlmProvider } from "../../../../src/integrations/integrations.types.js";
import { ConnectorCheckService } from "../../../../src/modules/system/connector-check.service.js";

describe("ConnectorCheckService", () => {
  it("returns instant ok results for mock connectors when checking all targets", async () => {
    const config = new ConfigService(loadConfig({ NODE_ENV: "test", OPSGATE_LLM_PROVIDER: "mock" }));
    const service = new ConnectorCheckService(config, new RuleFallbackLlmProvider());

    const results = await service.check("all");

    expect(results).toHaveLength(4);
    expect(results.every((item) => item.ok && item.mode === "mock")).toBe(true);
  });

  it("verifies live LLM pong success and masks leaked secrets on error", async () => {
    const config = new ConfigService(loadConfig({ NODE_ENV: "test" }));

    const liveOkLlm: LlmProvider = {
      name: "claude-cli",
      isLive: true,
      completeJson: async <T>() => ({ pong: true, echo: "ok" }) as T,
    };

    const okResults = await new ConnectorCheckService(config, liveOkLlm).check("llm");
    expect(okResults[0].ok).toBe(true);
    expect(okResults[0].mode).toBe("live");
    expect(okResults[0].provider).toBe("claude-cli");

    const throwingLlm: LlmProvider = {
      name: "anthropic",
      isLive: true,
      completeJson: async () => {
        throw new Error("Auth failed for key sk-ant-api03-secret1234567890");
      },
    };

    const failResults = await new ConnectorCheckService(config, throwingLlm).check("llm");
    expect(failResults[0].ok).toBe(false);
    expect(failResults[0].detail).toContain("[MASKED_SECRET]");
    expect(failResults[0].detail).not.toContain("secret1234567890");
  });
});
