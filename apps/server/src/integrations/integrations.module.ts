import { Global, Module, type DynamicModule, type Provider } from "@nestjs/common";
import {
  DOCS_ADAPTER_TOKEN,
  LLM_PROVIDER_TOKEN,
  MESSENGER_ADAPTER_TOKEN,
  TRACKER_ADAPTER_TOKEN,
} from "../common/constants/di-tokens.js";
import { ConfigService } from "../config/config.service.js";
import type { OpsGateConfig } from "../config/config.types.js";
import { AnthropicLlmProvider, RuleFallbackLlmProvider } from "./anthropic/anthropic-llm.provider.js";
import { ClaudeCliLlmProvider, isClaudeCliAvailable } from "./anthropic/claude-cli-llm.provider.js";
import { DiscordMessengerAdapter } from "./discord/discord-messenger.adapter.js";
import type { DocsAdapter, LlmProvider, MessengerAdapter, TrackerAdapter } from "./integrations.types.js";
import { JiraTrackerAdapter } from "./jira/jira-tracker.adapter.js";
import { MockDocsAdapter, MockMessengerAdapter, MockTrackerAdapter } from "./mock/mock.adapters.js";
import { NotionDocsAdapter } from "./notion/notion-docs.adapter.js";
import { OpenAiCompatibleLlmProvider } from "./openai/openai-compatible-llm.provider.js";

const GEMINI_OPENAI_COMPAT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";

export interface IntegrationsModuleOptions {
  messenger?: MessengerAdapter;
  docs?: DocsAdapter;
  tracker?: TrackerAdapter;
  llm?: LlmProvider;
}

function createLlmProvider(config: OpsGateConfig): LlmProvider {
  if (config.llmProvider === "mock") {
    return new RuleFallbackLlmProvider();
  }

  if (config.llmProvider === "claude-cli") {
    return isClaudeCliAvailable(config.claudeCliPath)
      ? new ClaudeCliLlmProvider({
          cliPath: config.claudeCliPath,
          model: config.claudeCliModel,
          timeoutMs: config.claudeCliTimeoutMs,
        })
      : new RuleFallbackLlmProvider();
  }

  if (config.llmProvider === "openai") {
    return config.openaiApiKey
      ? new OpenAiCompatibleLlmProvider({
          providerName: "openai",
          baseUrl: config.openaiBaseUrl,
          model: config.openaiModel,
          apiKey: config.openaiApiKey,
        })
      : new RuleFallbackLlmProvider();
  }

  if (config.llmProvider === "gemini") {
    return config.geminiApiKey
      ? new OpenAiCompatibleLlmProvider({
          providerName: "gemini",
          baseUrl: GEMINI_OPENAI_COMPAT_BASE_URL,
          model: config.geminiModel,
          apiKey: config.geminiApiKey,
        })
      : new RuleFallbackLlmProvider();
  }

  if (config.llmProvider === "ollama") {
    return config.ollamaBaseUrl
      ? new OpenAiCompatibleLlmProvider({
          providerName: "ollama",
          baseUrl: `${config.ollamaBaseUrl.replace(/\/$/, "")}/v1`,
          model: config.ollamaModel,
        })
      : new RuleFallbackLlmProvider();
  }

  if (config.anthropicApiKey) {
    return new AnthropicLlmProvider(config.anthropicApiKey, config.anthropicModel);
  }

  if (config.llmProvider === "auto") {
    if (config.openaiApiKey) {
      return new OpenAiCompatibleLlmProvider({
        providerName: "openai",
        baseUrl: config.openaiBaseUrl,
        model: config.openaiModel,
        apiKey: config.openaiApiKey,
      });
    }

    if (config.geminiApiKey) {
      return new OpenAiCompatibleLlmProvider({
        providerName: "gemini",
        baseUrl: GEMINI_OPENAI_COMPAT_BASE_URL,
        model: config.geminiModel,
        apiKey: config.geminiApiKey,
      });
    }

    if (config.ollamaBaseUrl) {
      return new OpenAiCompatibleLlmProvider({
        providerName: "ollama",
        baseUrl: `${config.ollamaBaseUrl.replace(/\/$/, "")}/v1`,
        model: config.ollamaModel,
      });
    }

    if (config.nodeEnv !== "test" && isClaudeCliAvailable(config.claudeCliPath)) {
      return new ClaudeCliLlmProvider({
        cliPath: config.claudeCliPath,
        model: config.claudeCliModel,
        timeoutMs: config.claudeCliTimeoutMs,
      });
    }
  }

  return new RuleFallbackLlmProvider();
}

@Global()
@Module({})
export class IntegrationsModule {
  static forRoot(options: IntegrationsModuleOptions = {}): DynamicModule {
    const providers: Provider[] = [
      {
        provide: MESSENGER_ADAPTER_TOKEN,
        inject: [ConfigService],
        useFactory: (configService: ConfigService): MessengerAdapter => {
          if (options.messenger) {
            return options.messenger;
          }

          const { discordBotToken, discordPublicKey, discordDefaultChannelId } = configService.value;

          if (discordBotToken && discordPublicKey) {
            return new DiscordMessengerAdapter(discordBotToken, discordDefaultChannelId);
          }

          return new MockMessengerAdapter();
        },
      },
      {
        provide: DOCS_ADAPTER_TOKEN,
        inject: [ConfigService],
        useFactory: (configService: ConfigService): DocsAdapter => {
          if (options.docs) {
            return options.docs;
          }

          const { notionApiKey, notionDatabaseId } = configService.value;

          if (notionApiKey && notionDatabaseId) {
            return new NotionDocsAdapter(notionApiKey, notionDatabaseId);
          }

          return new MockDocsAdapter();
        },
      },
      {
        provide: TRACKER_ADAPTER_TOKEN,
        inject: [ConfigService],
        useFactory: (configService: ConfigService): TrackerAdapter => {
          if (options.tracker) {
            return options.tracker;
          }

          const { jiraBaseUrl, jiraEmail, jiraApiToken, jiraProjectKey } = configService.value;

          if (jiraBaseUrl && jiraEmail && jiraApiToken && jiraProjectKey) {
            return new JiraTrackerAdapter(jiraBaseUrl, jiraEmail, jiraApiToken, jiraProjectKey);
          }

          return new MockTrackerAdapter();
        },
      },
      {
        provide: LLM_PROVIDER_TOKEN,
        inject: [ConfigService],
        useFactory: (configService: ConfigService): LlmProvider => {
          if (options.llm) {
            return options.llm;
          }

          return createLlmProvider(configService.value);
        },
      },
    ];

    return {
      module: IntegrationsModule,
      providers,
      exports: [
        MESSENGER_ADAPTER_TOKEN,
        DOCS_ADAPTER_TOKEN,
        TRACKER_ADAPTER_TOKEN,
        LLM_PROVIDER_TOKEN,
      ],
    };
  }
}
