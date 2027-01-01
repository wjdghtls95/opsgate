import type { ActionItem, RunRecord } from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { fetchWithTimeout, readErrorSnippet } from "../../common/utils/http.util.js";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import { ExternalHttpError } from "../../common/utils/publish-error.util.js";
import type { CreatedTicket, TrackerAdapter, TrackerTargetOptions } from "../integrations.types.js";
import type {
  JiraAdfParagraphNode,
  JiraCreateIssueRequest,
  JiraCreateIssueResponse,
  JiraCreateMetaIssueType,
  JiraCreateMetaIssueTypesResponse,
  JiraIssueTypeSelector,
} from "./jira.types.js";

function selectorEquals(a: JiraIssueTypeSelector, b: JiraIssueTypeSelector): boolean {
  return "id" in a && "id" in b
    ? a.id === b.id
    : "name" in a && "name" in b
      ? a.name === b.name
      : false;
}

function pickPreferredIssueType(candidates: JiraCreateMetaIssueType[], projectKey: string): JiraIssueTypeSelector {
  if (candidates.length === 0) {
    throw new Error(`Jira createmeta API returned no creatable issue types for project "${projectKey}"`);
  }

  const usable = candidates.filter((item) => {
    const rawName = (item.untranslatedName ?? item.name ?? "").toLowerCase();
    return item.subtask !== true && rawName !== "epic" && rawName !== "에픽";
  });

  const pool = usable.length > 0 ? usable : candidates;
  const preferred =
    pool.find((item) => {
      const untranslated = (item.untranslatedName ?? "").toLowerCase();
      const name = (item.name ?? "").toLowerCase();
      return untranslated === "task" || name === "task" || name === "작업";
    }) ??
    pool.find((item) => {
      const untranslated = (item.untranslatedName ?? "").toLowerCase();
      return untranslated === "story" || untranslated === "bug" || untranslated === "idea";
    }) ??
    pool[0];

  if (preferred?.id) {
    return { id: preferred.id };
  }
  if (preferred?.name) {
    return { name: preferred.name };
  }
  throw new Error(`Jira createmeta API returned an invalid issue type entry for project "${projectKey}"`);
}

export class JiraTrackerAdapter implements TrackerAdapter {
  readonly name = "jira";
  readonly isLive = true;
  private readonly issueTypeCache = new Map<string, JiraIssueTypeSelector>();

  constructor(
    private readonly baseUrl: string,
    private readonly email: string,
    private readonly apiToken: string,
    private readonly projectKey: string,
  ) {}

  async createTicket(
    run: RunRecord,
    item: ActionItem,
    notionUrl?: string,
    target?: TrackerTargetOptions,
  ): Promise<CreatedTicket> {
    const cleanBaseUrl = this.baseUrl.replace(/\/$/, "");
    const basicAuth = Buffer.from(`${this.email}:${this.apiToken}`).toString("base64");
    const effectiveProjectKey = target?.projectKey?.trim() || this.projectKey;

    const safeTitle = maskSensitiveData(item.title);
    const plainLines = [
      item.description?.trim() ? maskSensitiveData(item.description.trim()) : "",
      item.ownerRole?.trim() ? `담당 역할: ${maskSensitiveData(item.ownerRole.trim())}` : "",
      `원본 Run: ${run.id} (스레드: ${run.threadId})`,
    ].filter(Boolean);

    const descriptionParagraphs: JiraAdfParagraphNode[] = plainLines.map((line) => ({
      type: "paragraph",
      content: [{ type: "text", text: line }],
    }));

    const cleanNotionUrl = notionUrl?.trim();
    if (cleanNotionUrl) {
      descriptionParagraphs.push({
        type: "paragraph",
        content: [
          { type: "text", text: "Notion 요약 문서: " },
          {
            type: "text",
            text: cleanNotionUrl,
            marks: [{ type: "link", attrs: { href: cleanNotionUrl } }],
          },
        ],
      });
    }

    const hadCachedType = this.issueTypeCache.has(effectiveProjectKey);
    const issueType = await this.resolveIssueType(cleanBaseUrl, basicAuth, effectiveProjectKey);

    let response = await this.postCreateIssue(
      cleanBaseUrl,
      basicAuth,
      effectiveProjectKey,
      safeTitle,
      issueType,
      descriptionParagraphs,
    );

    if (response.status === 400 && hadCachedType) {
      this.issueTypeCache.delete(effectiveProjectKey);
      const refreshedType = await this.resolveIssueType(cleanBaseUrl, basicAuth, effectiveProjectKey);

      if (!selectorEquals(refreshedType, issueType)) {
        response = await this.postCreateIssue(
          cleanBaseUrl,
          basicAuth,
          effectiveProjectKey,
          safeTitle,
          refreshedType,
          descriptionParagraphs,
        );
      }
    }

    if (!response.ok) {
      const errorSnippet = await readErrorSnippet(response);
      throw new ExternalHttpError("jira", response.status, errorSnippet);
    }

    const data = (await response.json()) as JiraCreateIssueResponse;

    return {
      key: data.key,
      url: `${cleanBaseUrl}/browse/${data.key}`,
    };
  }

  private async postCreateIssue(
    cleanBaseUrl: string,
    basicAuth: string,
    projectKey: string,
    title: string,
    issuetype: JiraIssueTypeSelector,
    descriptionParagraphs: JiraAdfParagraphNode[],
  ): Promise<Response> {
    const requestBody: JiraCreateIssueRequest = {
      fields: {
        project: { key: projectKey },
        summary: `[OpsGate] ${title}`.slice(0, 240),
        issuetype,
        description: {
          type: "doc",
          version: 1,
          content: descriptionParagraphs,
        },
      },
    };

    return fetchWithTimeout(`${cleanBaseUrl}/rest/api/3/issue`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basicAuth}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(requestBody),
    });
  }

  private async resolveIssueType(
    cleanBaseUrl: string,
    basicAuth: string,
    projectKey: string,
  ): Promise<JiraIssueTypeSelector> {
    const cached = this.issueTypeCache.get(projectKey);
    if (cached) {
      return cached;
    }

    let response: Response;
    try {
      response = await fetchWithTimeout(
        `${cleanBaseUrl}/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes`,
        {
          headers: {
            Authorization: `Basic ${basicAuth}`,
            Accept: "application/json",
          },
        },
      );
    } catch (err) {
      throw new AppError({
        code: "PUBLISH_PREFLIGHT_FAILED",
        httpStatus: 502,
        layer: "adapter:jira",
        internalMessage: `Jira createmeta lookup failed before issue creation: ${err instanceof Error ? err.message : String(err)}`,
        publicMessage: "Jira 이슈 유형 정보를 조회하지 못했습니다. 잠시 후 자동 재시도됩니다",
      });
    }

    if (!response.ok) {
      const errorSnippet = await readErrorSnippet(response);
      throw new AppError({
        code: "PUBLISH_PREFLIGHT_FAILED",
        httpStatus: 502,
        layer: "adapter:jira",
        internalMessage: `Jira createmeta API ${response.status}: ${errorSnippet}`,
        publicMessage: "Jira 이슈 유형 정보를 조회하지 못했습니다. 잠시 후 자동 재시도됩니다",
      });
    }

    const meta = (await response.json()) as JiraCreateMetaIssueTypesResponse;
    const issueTypes = meta.issueTypes ?? meta.values ?? [];
    const selected = pickPreferredIssueType(issueTypes, projectKey);

    this.issueTypeCache.set(projectKey, selected);
    return selected;
  }
}
