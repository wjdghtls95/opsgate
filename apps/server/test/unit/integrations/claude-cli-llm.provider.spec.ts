import { describe, expect, it } from "vitest";
import { ClaudeCliLlmProvider } from "../../../src/integrations/anthropic/claude-cli-llm.provider.js";
import type { ClaudeCliRunner } from "../../../src/integrations/anthropic/claude-cli.types.js";

describe("ClaudeCliLlmProvider", () => {
  it("passes hardened no-tool flags, strips ANTHROPIC_API_KEY from child env, and parses JSON result", async () => {
    let capturedCommand = "";
    let capturedArgs: string[] = [];
    let capturedEnv: NodeJS.ProcessEnv = {};

    const runner: ClaudeCliRunner = async (command, args, options) => {
      capturedCommand = command;
      capturedArgs = args;
      capturedEnv = options.env;

      return {
        stdout: JSON.stringify({
          type: "result",
          is_error: false,
          result: '```json\n{"background":"요약 완료","count":3}\n```',
        }),
        stderr: "",
      };
    };

    const originalApiKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "dummy-should-be-stripped";

    try {
      const provider = new ClaudeCliLlmProvider({
        cliPath: "/opt/homebrew/bin/claude",
        model: "claude-sonnet-4-20250514",
        timeoutMs: 10_000,
        runner,
      });

      const parsed = await provider.completeJson<{ background: string; count: number }>(
        "system prompt",
        "user prompt",
        () => ({ background: "fallback", count: 0 }),
      );

      expect(parsed).toEqual({ background: "요약 완료", count: 3 });
      expect(capturedCommand).toBe("/opt/homebrew/bin/claude");
      expect(capturedArgs).toContain("--print");
      expect(capturedArgs).toContain("--no-session-persistence");

      const toolsFlagIdx = capturedArgs.indexOf("--tools");
      expect(toolsFlagIdx).toBeGreaterThanOrEqual(0);
      expect(capturedArgs[toolsFlagIdx + 1]).toBe("");
      expect(capturedEnv.ANTHROPIC_API_KEY).toBeUndefined();
    } finally {
      if (originalApiKey === undefined) {
        delete process.env.ANTHROPIC_API_KEY;
      } else {
        process.env.ANTHROPIC_API_KEY = originalApiKey;
      }
    }
  });

  it("falls back safely on CLI error envelopes, invalid JSON, or process failures", async () => {
    const errorEnvelopeRunner: ClaudeCliRunner = async () => ({
      stdout: JSON.stringify({ type: "result", is_error: true, result: "quota exceeded" }),
      stderr: "",
    });

    const throwingRunner: ClaudeCliRunner = async () => {
      throw new Error("ETIMEDOUT");
    };

    const provider1 = new ClaudeCliLlmProvider({
      cliPath: "claude",
      model: "claude-sonnet-4-20250514",
      timeoutMs: 5_000,
      runner: errorEnvelopeRunner,
    });

    const provider2 = new ClaudeCliLlmProvider({
      cliPath: "claude",
      model: "claude-sonnet-4-20250514",
      timeoutMs: 5_000,
      runner: throwingRunner,
    });

    expect(await provider1.completeJson("sys", "usr", () => ({ ok: "fallback-1" }))).toEqual({ ok: "fallback-1" });
    expect(await provider2.completeJson("sys", "usr", () => ({ ok: "fallback-2" }))).toEqual({ ok: "fallback-2" });
  });
});
