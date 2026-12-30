export interface OpenAiChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface OpenAiChatCompletionRequest {
  model: string;
  messages: OpenAiChatMessage[];
  temperature?: number;
  response_format?: {
    type: "json_object";
  };
}

export interface OpenAiChatChoice {
  message?: {
    content?: string | null;
  };
}

export interface OpenAiChatCompletionResponse {
  choices?: OpenAiChatChoice[];
}

export interface OpenAiCompatibleProviderOptions {
  providerName: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
}
