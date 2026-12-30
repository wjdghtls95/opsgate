import { fetchWithTimeout } from "../../common/utils/http.util.js";
import { extractJsonObject } from "../../common/utils/json.util.js";
import type { LlmProvider } from "../integrations.types.js";
import type { AnthropicMessageRequest, AnthropicMessageResponse } from "./anthropic.types.js";

const ANTHROPIC_MESSAGES_ENDPOINT = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_API_VERSION = "2023-06-01";
const JSON_ONLY_INSTRUCTION =
  "반드시 유효한 JSON 객체만 출력하세요. 마크다운 코드블록 없이 순수 JSON만 반환합니다.";

export class AnthropicLlmProvider implements LlmProvider {
  readonly name = "anthropic";
  readonly isLive = true;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
  ) {}

  async completeJson<T>(systemPrompt: string, userPrompt: string, fallback: () => T): Promise<T> {
    const requestBody: AnthropicMessageRequest = {
      model: this.model,
      max_tokens: 1600,
      system: `${systemPrompt}\n${JSON_ONLY_INSTRUCTION}`,
      messages: [{ role: "user", content: userPrompt }],
    };

    try {
      const response = await fetchWithTimeout(ANTHROPIC_MESSAGES_ENDPOINT, {
        method: "POST",
        headers: {
          "x-api-key": this.apiKey,
          "anthropic-version": ANTHROPIC_API_VERSION,
          "content-type": "application/json",
        },
        body: JSON.stringify(requestBody),
      });

      if (!response.ok) {
        return fallback();
      }

      const data = (await response.json()) as AnthropicMessageResponse;
      const textBlock = data.content?.find((block) => block.type === "text");
      const parsed = extractJsonObject<T>(textBlock?.text ?? "");

      return parsed ?? fallback();
    } catch {
      return fallback();
    }
  }
}

export class RuleFallbackLlmProvider implements LlmProvider {
  readonly name = "local-rule-demo";
  readonly isLive = false;

  async completeJson<T>(_systemPrompt: string, _userPrompt: string, fallback: () => T): Promise<T> {
    return fallback();
  }
}
