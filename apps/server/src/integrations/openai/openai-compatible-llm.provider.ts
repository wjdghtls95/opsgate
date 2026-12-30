import { fetchWithTimeout } from "../../common/utils/http.util.js";
import { extractJsonObject } from "../../common/utils/json.util.js";
import type { LlmProvider } from "../integrations.types.js";
import type {
  OpenAiChatCompletionRequest,
  OpenAiChatCompletionResponse,
  OpenAiCompatibleProviderOptions,
} from "./openai.types.js";

const JSON_ONLY_INSTRUCTION =
  "반드시 유효한 JSON 객체만 출력하세요. 마크다운 코드블록 없이 순수 JSON만 반환합니다.";

/**
 * Generic OpenAI-compatible Chat Completions provider.
 * Works out of the box with OpenAI, Google Gemini (OpenAI-compat endpoint), and local Ollama
 * simply by plugging the corresponding env key/URL.
 */
export class OpenAiCompatibleLlmProvider implements LlmProvider {
  readonly name: string;
  readonly isLive = true;

  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey?: string;

  constructor(options: OpenAiCompatibleProviderOptions) {
    this.name = options.providerName;
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.model = options.model;
    this.apiKey = options.apiKey;
  }

  async completeJson<T>(systemPrompt: string, userPrompt: string, fallback: () => T): Promise<T> {
    const requestBody: OpenAiChatCompletionRequest = {
      model: this.model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: `${systemPrompt}\n${JSON_ONLY_INSTRUCTION}` },
        { role: "user", content: userPrompt },
      ],
    };

    const headers: Record<string, string> = {
      "content-type": "application/json",
    };

    if (this.apiKey) {
      headers.authorization = `Bearer ${this.apiKey}`;
    }

    try {
      const response = await fetchWithTimeout(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody),
      });

      if (!response.ok) {
        return fallback();
      }

      const data = (await response.json()) as OpenAiChatCompletionResponse;
      const content = data.choices?.[0]?.message?.content ?? "";
      const parsed = extractJsonObject<T>(content);

      return parsed ?? fallback();
    } catch {
      return fallback();
    }
  }
}
