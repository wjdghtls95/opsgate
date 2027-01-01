import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import type { ConnectorStatus } from "@opsgate/shared";
import { isClaudeCliAvailable } from "../integrations/anthropic/claude-cli-llm.provider.js";
import type { LlmProviderMode, OpsGateConfig } from "./config.types.js";

function loadWorkspaceEnvFiles(): void {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), ".env"),
    resolve(currentDir, "../../../../.env"),
  ];

  for (const envPath of candidates) {
    if (existsSync(envPath)) {
      loadDotenv({ path: envPath, override: false });
    }
  }
}

loadWorkspaceEnvFiles();

const VALID_LLM_PROVIDERS = new Set<LlmProviderMode>([
  "auto",
  "anthropic",
  "claude-cli",
  "openai",
  "gemini",
  "ollama",
  "mock",
]);

function cleanEnvValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function parseCsvEnvValues(value: string | undefined): string[] {
  const cleaned = cleanEnvValue(value);
  if (!cleaned) {
    return [];
  }

  return cleaned
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parseLlmProviderMode(raw: string | undefined): LlmProviderMode {
  const value = cleanEnvValue(raw)?.toLowerCase() as LlmProviderMode | undefined;
  return value && VALID_LLM_PROVIDERS.has(value) ? value : "auto";
}

function resolveDisableLoginRateLimit(nodeEnv: string, rawFlag: string | undefined): boolean {
  // Never allow disabling brute-force protection in production
  if (nodeEnv === "production") {
    return false;
  }

  const normalized = cleanEnvValue(rawFlag)?.toLowerCase();

  if (normalized === "true") {
    return true;
  }

  if (normalized === "false") {
    return false;
  }

  // Disabled by default in local development for smooth manual testing; enabled in automated `test` suites.
  return nodeEnv === "development";
}

function resolveCookieSecure(nodeEnv: string, rawFlag: string | undefined): boolean {
  const normalized = cleanEnvValue(rawFlag)?.toLowerCase();

  if (normalized === "true") {
    return true;
  }

  if (normalized === "false") {
    return false;
  }

  // Fail-Closed default: enforce Secure cookie flag in production (HTTPS / localhost).
  return nodeEnv === "production";
}

function collectMissingKeys(entries: Array<[string, string | undefined]>): string[] {
  return entries.filter(([, value]) => !value).map(([key]) => key);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): OpsGateConfig {
  const nodeEnv = cleanEnvValue(env.NODE_ENV) ?? "development";
  const parsedTimeout = Number(env.CLAUDE_CLI_TIMEOUT_MS ?? 30_000);
  const parsedAlertRpm = Number(env.OPSGATE_ALERT_WEBHOOK_RPM ?? 20);

  return {
    nodeEnv,
    host: cleanEnvValue(env.OPSGATE_HOST) ?? (nodeEnv === "production" ? "0.0.0.0" : "127.0.0.1"),
    port: Number(env.PORT ?? 3400),
    dbPath: cleanEnvValue(env.OPSGATE_DB_PATH) ?? "./data/opsgate.sqlite",
    cookieSecure: resolveCookieSecure(nodeEnv, env.OPSGATE_COOKIE_SECURE),
    allowSelfApproval: env.OPSGATE_ALLOW_SELF_APPROVAL === "true",
    disableLoginRateLimit: resolveDisableLoginRateLimit(nodeEnv, env.OPSGATE_DISABLE_LOGIN_RATE_LIMIT),
    bootstrapEmail: cleanEnvValue(env.OPSGATE_BOOTSTRAP_EMAIL),
    bootstrapPassword: cleanEnvValue(env.OPSGATE_BOOTSTRAP_PASSWORD),
    llmProvider: parseLlmProviderMode(env.OPSGATE_LLM_PROVIDER),
    anthropicApiKey: cleanEnvValue(env.ANTHROPIC_API_KEY),
    anthropicModel: cleanEnvValue(env.ANTHROPIC_MODEL) ?? "claude-sonnet-5-6",
    claudeCliPath: cleanEnvValue(env.CLAUDE_CLI_PATH) ?? "claude",
    claudeCliModel: cleanEnvValue(env.CLAUDE_CLI_MODEL) ?? "sonnet",
    claudeCliTimeoutMs: Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 30_000,
    openaiApiKey: cleanEnvValue(env.OPENAI_API_KEY),
    openaiModel: cleanEnvValue(env.OPENAI_MODEL) ?? "gpt-4o-mini",
    openaiBaseUrl: cleanEnvValue(env.OPENAI_BASE_URL) ?? "https://api.openai.com/v1",
    geminiApiKey: cleanEnvValue(env.GEMINI_API_KEY),
    geminiModel: cleanEnvValue(env.GEMINI_MODEL) ?? "gemini-2.5-flash",
    ollamaBaseUrl: cleanEnvValue(env.OLLAMA_BASE_URL),
    ollamaModel: cleanEnvValue(env.OLLAMA_MODEL) ?? "llama3.2",
    discordBotToken: cleanEnvValue(env.DISCORD_BOT_TOKEN),
    discordPublicKey: cleanEnvValue(env.DISCORD_PUBLIC_KEY),
    discordApplicationId: cleanEnvValue(env.DISCORD_APPLICATION_ID),
    discordDefaultChannelId: cleanEnvValue(env.DISCORD_DEFAULT_CHANNEL_ID),
    discordApproverIds: parseCsvEnvValues(env.DISCORD_APPROVER_IDS),
    alertWebhookSecret: cleanEnvValue(env.OPSGATE_ALERT_WEBHOOK_SECRET),
    alertWebhookRpm: Number.isFinite(parsedAlertRpm) && parsedAlertRpm > 0 ? Math.floor(parsedAlertRpm) : 20,
    notionApiKey: cleanEnvValue(env.NOTION_API_KEY),
    notionDatabaseId: cleanEnvValue(env.NOTION_DATABASE_ID),
    jiraBaseUrl: cleanEnvValue(env.JIRA_BASE_URL),
    jiraEmail: cleanEnvValue(env.JIRA_EMAIL),
    jiraApiToken: cleanEnvValue(env.JIRA_API_TOKEN),
    jiraProjectKey: cleanEnvValue(env.JIRA_PROJECT_KEY),
    krokiBaseUrl: cleanEnvValue(env.KROKI_BASE_URL) ?? "https://kroki.io",
    quickChartBaseUrl: cleanEnvValue(env.QUICKCHART_BASE_URL) ?? "https://quickchart.io/chart",
  };
}

function resolveLlmConnectorStatus(config: OpsGateConfig): ConnectorStatus {
  if (config.llmProvider === "mock") {
    return { name: "llm", mode: "mock", label: "로컬 규칙 분석기 (Mock 강제)", missingKeys: [] };
  }

  if (config.llmProvider === "claude-cli") {
    const available = isClaudeCliAvailable(config.claudeCliPath);
    return {
      name: "llm",
      mode: available ? "live" : "mock",
      label: available ? `Claude CLI (Local: ${config.claudeCliModel})` : "로컬 규칙 분석기 (Claude CLI 미감지)",
      missingKeys: available ? [] : ["CLAUDE_CLI_PATH"],
    };
  }

  if (config.llmProvider === "openai") {
    return config.openaiApiKey
      ? { name: "llm", mode: "live", label: `OpenAI (${config.openaiModel})`, missingKeys: [] }
      : { name: "llm", mode: "mock", label: "로컬 규칙 분석기 (Demo)", missingKeys: ["OPENAI_API_KEY"] };
  }

  if (config.llmProvider === "gemini") {
    return config.geminiApiKey
      ? { name: "llm", mode: "live", label: `Gemini (${config.geminiModel})`, missingKeys: [] }
      : { name: "llm", mode: "mock", label: "로컬 규칙 분석기 (Demo)", missingKeys: ["GEMINI_API_KEY"] };
  }

  if (config.llmProvider === "ollama") {
    return config.ollamaBaseUrl
      ? { name: "llm", mode: "live", label: `Ollama (${config.ollamaModel})`, missingKeys: [] }
      : { name: "llm", mode: "mock", label: "로컬 규칙 분석기 (Demo)", missingKeys: ["OLLAMA_BASE_URL"] };
  }

  if (config.anthropicApiKey) {
    return { name: "llm", mode: "live", label: `Claude API (${config.anthropicModel})`, missingKeys: [] };
  }

  if (config.llmProvider === "auto") {
    if (config.openaiApiKey) {
      return { name: "llm", mode: "live", label: `OpenAI (${config.openaiModel})`, missingKeys: [] };
    }

    if (config.geminiApiKey) {
      return { name: "llm", mode: "live", label: `Gemini (${config.geminiModel})`, missingKeys: [] };
    }

    if (config.ollamaBaseUrl) {
      return { name: "llm", mode: "live", label: `Ollama (${config.ollamaModel})`, missingKeys: [] };
    }

    if (config.nodeEnv !== "test" && isClaudeCliAvailable(config.claudeCliPath)) {
      return { name: "llm", mode: "live", label: `Claude CLI (Local: ${config.claudeCliModel})`, missingKeys: [] };
    }
  }

  return {
    name: "llm",
    mode: "mock",
    label: "로컬 규칙 분석기 (Demo)",
    missingKeys: ["ANTHROPIC_API_KEY"],
  };
}

export function getConnectorStatuses(config: OpsGateConfig): ConnectorStatus[] {
  const discordMissing = collectMissingKeys([
    ["DISCORD_BOT_TOKEN", config.discordBotToken],
    ["DISCORD_PUBLIC_KEY", config.discordPublicKey],
  ]);
  const notionMissing = collectMissingKeys([
    ["NOTION_API_KEY", config.notionApiKey],
    ["NOTION_DATABASE_ID", config.notionDatabaseId],
  ]);
  const jiraMissing = collectMissingKeys([
    ["JIRA_BASE_URL", config.jiraBaseUrl],
    ["JIRA_EMAIL", config.jiraEmail],
    ["JIRA_API_TOKEN", config.jiraApiToken],
    ["JIRA_PROJECT_KEY", config.jiraProjectKey],
  ]);

  return [
    resolveLlmConnectorStatus(config),
    {
      name: "discord",
      mode: discordMissing.length === 0 ? "live" : "mock",
      label: discordMissing.length === 0 ? "Discord Bot + Webhook" : "Mock 메신저 (어드민 연동)",
      missingKeys: discordMissing,
    },
    {
      name: "notion",
      mode: notionMissing.length === 0 ? "live" : "mock",
      label: notionMissing.length === 0 ? "Notion Database" : "Mock 문서 저장소",
      missingKeys: notionMissing,
    },
    {
      name: "jira",
      mode: jiraMissing.length === 0 ? "live" : "mock",
      label: jiraMissing.length === 0 ? `Jira (${config.jiraProjectKey})` : "Mock 이슈 트래커",
      missingKeys: jiraMissing,
    },
  ];
}
