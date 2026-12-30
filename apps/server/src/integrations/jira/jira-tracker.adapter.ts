import type { AnalysisReport, RunRecord } from "@opsgate/shared";
import { fetchWithTimeout, readErrorSnippet } from "../../common/utils/http.util.js";
import type { CreatedTicketsResult, TrackerAdapter } from "../integrations.types.js";
import type { JiraCreateIssueRequest, JiraCreateIssueResponse } from "./jira.types.js";

export class JiraTrackerAdapter implements TrackerAdapter {
  readonly name = "jira";
  readonly isLive = true;

  constructor(
    private readonly baseUrl: string,
    private readonly email: string,
    private readonly apiToken: string,
    private readonly projectKey: string,
  ) {}

  async createTickets(
    run: RunRecord,
    report: AnalysisReport,
    notionUrl?: string,
  ): Promise<CreatedTicketsResult> {
    const cleanBaseUrl = this.baseUrl.replace(/\/$/, "");
    const basicAuth = Buffer.from(`${this.email}:${this.apiToken}`).toString("base64");

    const keys: string[] = [];
    const urls: string[] = [];

    for (const item of report.actionItems) {
      const descriptionLines = [
        item.description,
        `담당 역할: ${item.ownerRole}`,
        `원본 Run: ${run.id} (스레드: ${run.threadId})`,
        notionUrl ? `Notion 요약 문서: ${notionUrl}` : "",
      ].filter(Boolean);

      const requestBody: JiraCreateIssueRequest = {
        fields: {
          project: { key: this.projectKey },
          summary: `[OpsGate] ${item.title}`.slice(0, 240),
          issuetype: { name: "Task" },
          description: {
            type: "doc",
            version: 1,
            content: descriptionLines.map((line) => ({
              type: "paragraph",
              content: [{ type: "text", text: line }],
            })),
          },
        },
      };

      const response = await fetchWithTimeout(`${cleanBaseUrl}/rest/api/3/issue`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${basicAuth}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(requestBody),
      });

      if (!response.ok) {
        const errorSnippet = await readErrorSnippet(response);
        throw new Error(`Jira API ${response.status}: ${errorSnippet}`);
      }

      const data = (await response.json()) as JiraCreateIssueResponse;
      keys.push(data.key);
      urls.push(`${cleanBaseUrl}/browse/${data.key}`);
    }

    return { keys, urls };
  }
}
