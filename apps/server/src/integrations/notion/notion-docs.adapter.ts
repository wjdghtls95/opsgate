import type { AnalysisReport, RunRecord } from "@opsgate/shared";
import { fetchWithTimeout, readErrorSnippet } from "../../common/utils/http.util.js";
import type { CreatedDocPage, DocsAdapter, DocsTargetOptions } from "../integrations.types.js";
import type {
  NotionBlock,
  NotionBulletedListBlock,
  NotionCreatePageRequest,
  NotionCreatePageResponse,
  NotionHeadingBlock,
  NotionImageBlock,
  NotionParagraphBlock,
} from "./notion.types.js";

const NOTION_PAGES_ENDPOINT = "https://api.notion.com/v1/pages";
const NOTION_API_VERSION = "2022-06-28";

function headingBlock(content: string): NotionHeadingBlock {
  return {
    object: "block",
    type: "heading_2",
    heading_2: { rich_text: [{ type: "text", text: { content } }] },
  };
}

function paragraphBlock(content: string): NotionParagraphBlock {
  return {
    object: "block",
    type: "paragraph",
    paragraph: { rich_text: [{ type: "text", text: { content: content.slice(0, 1900) } }] },
  };
}

function bulletBlock(content: string): NotionBulletedListBlock {
  return {
    object: "block",
    type: "bulleted_list_item",
    bulleted_list_item: { rich_text: [{ type: "text", text: { content: content.slice(0, 1900) } }] },
  };
}

function imageBlock(url: string): NotionImageBlock {
  return {
    object: "block",
    type: "image",
    image: { type: "external", external: { url } },
  };
}

export class NotionDocsAdapter implements DocsAdapter {
  readonly name = "notion";
  readonly isLive = true;

  constructor(
    private readonly apiKey: string,
    private readonly databaseId: string,
  ) {}

  async createSummaryPage(
    run: RunRecord,
    report: AnalysisReport,
    target?: DocsTargetOptions,
  ): Promise<CreatedDocPage> {
    const effectiveDatabaseId = target?.databaseId?.trim() || this.databaseId;
    const estimateSummary = [
      `가능 여부: ${report.estimate.feasible}`,
      `예상 공수: ${report.estimate.effortHoursMin}~${report.estimate.effortHoursMax}시간`,
      `예상 월 비용: ${report.estimate.monthlyCostKrwMin.toLocaleString()}~${report.estimate.monthlyCostKrwMax.toLocaleString()}원`,
    ].join(" | ");

    const children: NotionBlock[] = [
      headingBlock("1. 배경 및 요약"),
      paragraphBlock(report.background),
      headingBlock("2. 결정 사항"),
      ...report.decisions.map((decision) => bulletBlock(decision)),
      headingBlock("3. 타당성·비용·리소스 추정"),
      paragraphBlock(estimateSummary),
    ];

    if (report.visual.kind !== "none" && report.visual.previewUrl) {
      children.push(headingBlock(`4. 시각화 (${report.visual.title})`));
      children.push(imageBlock(report.visual.previewUrl));
    }

    const requestBody: NotionCreatePageRequest = {
      parent: { database_id: effectiveDatabaseId },
      properties: {
        Name: {
          title: [{ text: { content: `[OpsGate] ${run.title}`.slice(0, 100) } }],
        },
      },
      children,
    };

    const response = await fetchWithTimeout(NOTION_PAGES_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Notion-Version": NOTION_API_VERSION,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      const errorSnippet = await readErrorSnippet(response);
      throw new Error(`Notion API ${response.status}: ${errorSnippet}`);
    }

    const data = (await response.json()) as NotionCreatePageResponse;

    return { id: data.id, url: data.url };
  }
}
