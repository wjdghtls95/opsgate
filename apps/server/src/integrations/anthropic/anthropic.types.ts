export interface AnthropicPromptMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AnthropicMessageRequest {
  model: string;
  max_tokens: number;
  system: string;
  messages: AnthropicPromptMessage[];
}

export interface AnthropicContentBlock {
  type: string;
  text?: string;
}

export interface AnthropicMessageResponse {
  content?: AnthropicContentBlock[];
}
