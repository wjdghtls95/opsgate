export type LlmProviderMode = "auto" | "anthropic" | "claude-cli" | "openai" | "gemini" | "ollama" | "mock";

export interface OpsGateConfig {
  nodeEnv: string;
  host: string;
  port: number;
  dbPath: string;
  autoApproveLowRisk: boolean;
  allowSelfApproval: boolean;
  disableLoginRateLimit: boolean;
  bootstrapEmail?: string;
  bootstrapPassword?: string;
  llmProvider: LlmProviderMode;
  anthropicApiKey?: string;
  anthropicModel: string;
  claudeCliPath: string;
  claudeCliModel: string;
  claudeCliTimeoutMs: number;
  openaiApiKey?: string;
  openaiModel: string;
  openaiBaseUrl: string;
  geminiApiKey?: string;
  geminiModel: string;
  ollamaBaseUrl?: string;
  ollamaModel: string;
  discordBotToken?: string;
  discordPublicKey?: string;
  discordApplicationId?: string;
  discordDefaultChannelId?: string;
  discordApproverIds: string[];
  notionApiKey?: string;
  notionDatabaseId?: string;
  jiraBaseUrl?: string;
  jiraEmail?: string;
  jiraApiToken?: string;
  jiraProjectKey?: string;
  krokiBaseUrl: string;
  quickChartBaseUrl: string;
}
