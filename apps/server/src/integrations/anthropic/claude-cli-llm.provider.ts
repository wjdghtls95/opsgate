import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { extractJsonObject } from "../../common/utils/json.util.js";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import type { LlmCompletionResult, LlmProvider } from "../integrations.types.js";
import type {
  ClaudeCliExecResult,
  ClaudeCliJsonEnvelope,
  ClaudeCliProviderOptions,
  ClaudeCliRunner,
} from "./claude-cli.types.js";

const execFileAsync = promisify(execFile);

const JSON_ONLY_INSTRUCTION =
  "반드시 유효한 JSON 객체만 출력하세요. 마크다운 코드블록 없이 순수 JSON만 반환합니다.";

const MAX_STDOUT_BYTES = 1024 * 1024;

const defaultCliRunner: ClaudeCliRunner = async (command, args, options): Promise<ClaudeCliExecResult> => {
  const { stdout, stderr } = await execFileAsync(command, args, {
    timeout: options.timeoutMs,
    maxBuffer: MAX_STDOUT_BYTES,
    env: options.env,
    encoding: "utf8",
  });

  return { stdout, stderr };
};

let cachedAvailability: { cliPath: string; available: boolean } | null = null;

export function isClaudeCliAvailable(cliPath = "claude"): boolean {
  if (cachedAvailability && cachedAvailability.cliPath === cliPath) {
    return cachedAvailability.available;
  }

  let available = false;

  try {
    execFileSync(cliPath, ["--version"], {
      timeout: 2000,
      stdio: "ignore",
    });
    available = true;
  } catch {
    available = false;
  }

  cachedAvailability = { cliPath, available };
  return available;
}

/**
 * Local-only LLM provider backed by the user's logged-in Claude CLI subscription.
 *
 * Security hardening:
 * - Uses `execFile` (no shell interpolation)
 * - Passes `--tools ""` so untrusted chat text can never invoke Bash/Edit/WebFetch tools
 * - Passes `--no-session-persistence` so automated runs do not pollute local session history
 * - Strips `ANTHROPIC_API_KEY` from the child process env so subscription auth is used cleanly
 */
export class ClaudeCliLlmProvider implements LlmProvider {
  readonly name = "claude-cli";
  readonly isLive = true;

  private readonly cliPath: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly runner: ClaudeCliRunner;

  constructor(options: ClaudeCliProviderOptions) {
    this.cliPath = options.cliPath;
    this.model = options.model;
    this.timeoutMs = options.timeoutMs;
    this.runner = options.runner ?? defaultCliRunner;
  }

  async completeJson<T>(systemPrompt: string, userPrompt: string, fallback: () => T): Promise<T> {
    const result = await this.completeJsonWithMeta(systemPrompt, userPrompt, fallback);
    return result.data;
  }

  async completeJsonWithMeta<T>(
    systemPrompt: string,
    userPrompt: string,
    fallback: () => T,
  ): Promise<LlmCompletionResult<T>> {
    const args = [
      "--print",
      "--output-format",
      "json",
      "--tools",
      "",
      "--no-session-persistence",
      "--model",
      this.model,
      "--system-prompt",
      `${systemPrompt}\n${JSON_ONLY_INSTRUCTION}`,
      userPrompt,
    ];

    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    delete childEnv.ANTHROPIC_API_KEY;

    try {
      const { stdout } = await this.runner(this.cliPath, args, {
        timeoutMs: this.timeoutMs,
        env: childEnv,
      });

      const envelope = extractJsonObject<ClaudeCliJsonEnvelope>(stdout);

      if (envelope?.is_error) {
        const detail = typeof envelope.result === "string" ? maskSensitiveData(envelope.result).slice(0, 160) : "";
        return {
          data: fallback(),
          source: "fallback_on_error",
          provider: this.name,
          failureReason: `Claude CLI returned error${detail ? `: ${detail}` : ""}`,
        };
      }

      const rawText = typeof envelope?.result === "string" ? envelope.result : stdout;
      const parsed = extractJsonObject<T>(rawText);

      if (!parsed) {
        return {
          data: fallback(),
          source: "fallback_on_error",
          provider: this.name,
          failureReason: "Claude CLI returned non-JSON or empty output",
        };
      }

      return {
        data: parsed,
        source: "llm",
        provider: this.name,
      };
    } catch (err) {
      const message = maskSensitiveData(err instanceof Error ? err.message : String(err));
      return {
        data: fallback(),
        source: "fallback_on_error",
        provider: this.name,
        failureReason: `Claude CLI execution failed: ${message}`.slice(0, 240),
      };
    }
  }
}
