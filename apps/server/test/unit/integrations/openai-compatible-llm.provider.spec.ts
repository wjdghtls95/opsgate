import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAiCompatibleLlmProvider } from "../../../src/integrations/openai/openai-compatible-llm.provider.js";

describe("OpenAiCompatibleLlmProvider", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("calls /chat/completions with Bearer auth and parses JSON completion content", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"background":"OpenAI 요약","count":2}' } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const provider = new OpenAiCompatibleLlmProvider({
      providerName: "openai",
      baseUrl: "https://api.openai.com/v1/",
      model: "gpt-4o-mini",
      apiKey: "test-key",
    });

    const result = await provider.completeJson<{ background: string; count: number }>(
      "sys",
      "usr",
      () => ({ background: "fallback", count: 0 }),
    );

    expect(result).toEqual({ background: "OpenAI 요약", count: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect((init?.headers as Record<string, string>).authorization).toBe("Bearer test-key");
  });

  it("returns fallback when endpoint responds with HTTP error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("rate limited", { status: 429 }));

    const provider = new OpenAiCompatibleLlmProvider({
      providerName: "ollama",
      baseUrl: "http://localhost:11434/v1",
      model: "llama3.2",
    });

    const result = await provider.completeJson("sys", "usr", () => ({ ok: "fallback" }));
    expect(result).toEqual({ ok: "fallback" });
  });
});
