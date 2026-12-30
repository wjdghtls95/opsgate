import { Inject, Injectable } from "@nestjs/common";
import type { ConnectorCheckResult, ConnectorCheckTarget, ConnectorName } from "@opsgate/shared";
import { LLM_PROVIDER_TOKEN } from "../../common/constants/di-tokens.js";
import { fetchWithTimeout, readErrorSnippet } from "../../common/utils/http.util.js";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import { ConfigService } from "../../config/config.service.js";
import type { LlmProvider } from "../../integrations/integrations.types.js";

interface LlmPongPayload {
  pong?: boolean;
  echo?: string;
}

interface DiscordBotUserResponse {
  username?: string;
  discriminator?: string;
}

interface NotionDatabaseTitleItem {
  plain_text?: string;
}

interface NotionDatabaseMetaResponse {
  title?: NotionDatabaseTitleItem[];
}

interface JiraMyselfResponse {
  displayName?: string;
  emailAddress?: string;
}

const ALL_CONNECTORS: ConnectorName[] = ["llm", "discord", "notion", "jira"];
const DISCORD_ME_URL = "https://discord.com/api/v10/users/@me";
const NOTION_API_VERSION = "2022-06-28";

@Injectable()
export class ConnectorCheckService {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(LLM_PROVIDER_TOKEN) private readonly llm: LlmProvider,
  ) {}

  async check(target: ConnectorCheckTarget): Promise<ConnectorCheckResult[]> {
    const names: ConnectorName[] = target === "all" ? ALL_CONNECTORS : [target];

    return Promise.all(names.map((name) => this.checkSingle(name)));
  }

  private async checkSingle(name: ConnectorName): Promise<ConnectorCheckResult> {
    if (name === "llm") {
      return this.checkLlm();
    }

    if (name === "discord") {
      return this.checkDiscord();
    }

    if (name === "notion") {
      return this.checkNotion();
    }

    return this.checkJira();
  }

  private async checkLlm(): Promise<ConnectorCheckResult> {
    const startedAt = performance.now();
    const checkedAt = new Date().toISOString();

    if (!this.llm.isLive) {
      return {
        name: "llm",
        mode: "mock",
        provider: this.llm.name,
        ok: true,
        latencyMs: Math.round(performance.now() - startedAt),
        detail: "Mock 모드 동작 중 (외부 키 또는 로컬 CLI 미연결)",
        checkedAt,
      };
    }

    try {
      const sentinel: LlmPongPayload = { pong: false, echo: "__fallback__" };
      const response = await this.llm.completeJson<LlmPongPayload>(
        'You are a health check responder. Reply ONLY with {"pong":true,"echo":"ok"}.',
        "ping",
        () => sentinel,
      );

      const latencyMs = Math.round(performance.now() - startedAt);
      const succeeded = response.pong === true && response.echo !== "__fallback__";

      return {
        name: "llm",
        mode: "live",
        provider: this.llm.name,
        ok: succeeded,
        latencyMs,
        detail: succeeded
          ? `pong 정상 수신 (${this.llm.name})`
          : `LLM 응답 실패 또는 fallback 전환됨 (${this.llm.name})`,
        checkedAt,
      };
    } catch (err) {
      return this.buildFailure("llm", this.llm.name, startedAt, checkedAt, err);
    }
  }

  private async checkDiscord(): Promise<ConnectorCheckResult> {
    const startedAt = performance.now();
    const checkedAt = new Date().toISOString();
    const { discordBotToken, discordPublicKey } = this.config.value;

    if (!discordBotToken || !discordPublicKey) {
      return {
        name: "discord",
        mode: "mock",
        provider: "mock-messenger",
        ok: true,
        latencyMs: Math.round(performance.now() - startedAt),
        detail: "Mock 모드 동작 중 (DISCORD_BOT_TOKEN / DISCORD_PUBLIC_KEY 미설정)",
        checkedAt,
      };
    }

    try {
      const response = await fetchWithTimeout(DISCORD_ME_URL, {
        headers: { Authorization: `Bot ${discordBotToken}` },
      });

      const latencyMs = Math.round(performance.now() - startedAt);

      if (!response.ok) {
        const snippet = await readErrorSnippet(response);
        return {
          name: "discord",
          mode: "live",
          provider: "discord",
          ok: false,
          latencyMs,
          detail: maskSensitiveData(`Discord API ${response.status}: ${snippet}`),
          checkedAt,
        };
      }

      const bot = (await response.json()) as DiscordBotUserResponse;

      return {
        name: "discord",
        mode: "live",
        provider: "discord",
        ok: true,
        latencyMs,
        detail: `Discord Bot 연결 정상 (${bot.username ?? "bot"})`,
        checkedAt,
      };
    } catch (err) {
      return this.buildFailure("discord", "discord", startedAt, checkedAt, err);
    }
  }

  private async checkNotion(): Promise<ConnectorCheckResult> {
    const startedAt = performance.now();
    const checkedAt = new Date().toISOString();
    const { notionApiKey, notionDatabaseId } = this.config.value;

    if (!notionApiKey || !notionDatabaseId) {
      return {
        name: "notion",
        mode: "mock",
        provider: "mock-notion",
        ok: true,
        latencyMs: Math.round(performance.now() - startedAt),
        detail: "Mock 모드 동작 중 (NOTION_API_KEY / NOTION_DATABASE_ID 미설정)",
        checkedAt,
      };
    }

    try {
      const response = await fetchWithTimeout(`https://api.notion.com/v1/databases/${notionDatabaseId}`, {
        headers: {
          Authorization: `Bearer ${notionApiKey}`,
          "Notion-Version": NOTION_API_VERSION,
        },
      });

      const latencyMs = Math.round(performance.now() - startedAt);

      if (!response.ok) {
        const snippet = await readErrorSnippet(response);
        return {
          name: "notion",
          mode: "live",
          provider: "notion",
          ok: false,
          latencyMs,
          detail: maskSensitiveData(`Notion API ${response.status}: ${snippet}`),
          checkedAt,
        };
      }

      const dbMeta = (await response.json()) as NotionDatabaseMetaResponse;
      const title = (dbMeta.title ?? []).map((item) => item.plain_text ?? "").join("").trim() || notionDatabaseId;

      return {
        name: "notion",
        mode: "live",
        provider: "notion",
        ok: true,
        latencyMs,
        detail: `Notion DB 접근 정상 (${title})`,
        checkedAt,
      };
    } catch (err) {
      return this.buildFailure("notion", "notion", startedAt, checkedAt, err);
    }
  }

  private async checkJira(): Promise<ConnectorCheckResult> {
    const startedAt = performance.now();
    const checkedAt = new Date().toISOString();
    const { jiraBaseUrl, jiraEmail, jiraApiToken, jiraProjectKey } = this.config.value;

    if (!jiraBaseUrl || !jiraEmail || !jiraApiToken || !jiraProjectKey) {
      return {
        name: "jira",
        mode: "mock",
        provider: "mock-jira",
        ok: true,
        latencyMs: Math.round(performance.now() - startedAt),
        detail: "Mock 모드 동작 중 (JIRA_* 환경변수 미설정)",
        checkedAt,
      };
    }

    try {
      const cleanBaseUrl = jiraBaseUrl.replace(/\/$/, "");
      const basicAuth = Buffer.from(`${jiraEmail}:${jiraApiToken}`).toString("base64");

      const response = await fetchWithTimeout(`${cleanBaseUrl}/rest/api/3/myself`, {
        headers: {
          Authorization: `Basic ${basicAuth}`,
          Accept: "application/json",
        },
      });

      const latencyMs = Math.round(performance.now() - startedAt);

      if (!response.ok) {
        const snippet = await readErrorSnippet(response);
        return {
          name: "jira",
          mode: "live",
          provider: "jira",
          ok: false,
          latencyMs,
          detail: maskSensitiveData(`Jira API ${response.status}: ${snippet}`),
          checkedAt,
        };
      }

      const myself = (await response.json()) as JiraMyselfResponse;

      return {
        name: "jira",
        mode: "live",
        provider: "jira",
        ok: true,
        latencyMs,
        detail: `Jira 연결 정상 (${myself.displayName ?? jiraProjectKey})`,
        checkedAt,
      };
    } catch (err) {
      return this.buildFailure("jira", "jira", startedAt, checkedAt, err);
    }
  }

  private buildFailure(
    name: ConnectorName,
    provider: string,
    startedAt: number,
    checkedAt: string,
    err: unknown,
  ): ConnectorCheckResult {
    const rawMessage = err instanceof Error ? err.message : String(err);

    return {
      name,
      mode: "live",
      provider,
      ok: false,
      latencyMs: Math.round(performance.now() - startedAt),
      detail: maskSensitiveData(rawMessage),
      checkedAt,
    };
  }
}
