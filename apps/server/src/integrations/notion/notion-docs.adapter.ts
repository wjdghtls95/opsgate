import type { AnalysisReport, RunRecord } from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { fetchWithTimeout, readErrorSnippet } from "../../common/utils/http.util.js";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import { ExternalHttpError } from "../../common/utils/publish-error.util.js";
import type { CreatedDocPage, DocsAdapter, DocsTargetOptions } from "../integrations.types.js";
import type {
  NotionBlock,
  NotionBulletedListBlock,
  NotionCreatePageRequest,
  NotionCreatePageResponse,
  NotionDatabaseSchemaResponse,
  NotionHeadingBlock,
  NotionImageBlock,
  NotionParagraphBlock,
} from "./notion.types.js";

const NOTION_PAGES_ENDPOINT = "https://api.notion.com/v1/pages";
const NOTION_DATABASES_ENDPOINT = "https://api.notion.com/v1/databases";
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
  private readonly titlePropertyCache = new Map<string, string>();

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
    const hadCachedTitle = this.titlePropertyCache.has(effectiveDatabaseId);
    const titlePropertyName = await this.resolveTitlePropertyName(effectiveDatabaseId);
    const safeTitle = maskSensitiveData(run.title);
    const children = this.buildPageBlocks(report);

    let response = await this.postCreatePage(effectiveDatabaseId, titlePropertyName, safeTitle, children);

    // If a cached title property name became stale after a Notion DB column rename,
    // 400 guarantees no page was created -> refresh schema once and retry only if the name changed.
    if (response.status === 400 && hadCachedTitle) {
      this.titlePropertyCache.delete(effectiveDatabaseId);
      const refreshedName = await this.resolveTitlePropertyName(effectiveDatabaseId);

      if (refreshedName !== titlePropertyName) {
        response = await this.postCreatePage(effectiveDatabaseId, refreshedName, safeTitle, children);
      }
    }

    if (!response.ok) {
      const errorSnippet = await readErrorSnippet(response);
      throw new ExternalHttpError("notion", response.status, errorSnippet);
    }

    const data = (await response.json()) as NotionCreatePageResponse;

    return { id: data.id, url: data.url };
  }

  private buildPageBlocks(report: AnalysisReport): NotionBlock[] {
    const estimateSummary = [
      `가능 여부: ${report.estimate.feasible}`,
      `예상 공수: ${report.estimate.effortHoursMin}~${report.estimate.effortHoursMax}시간`,
      `예상 월 비용: ${report.estimate.monthlyCostKrwMin.toLocaleString()}~${report.estimate.monthlyCostKrwMax.toLocaleString()}원`,
    ].join(" | ");

    const children: NotionBlock[] = [
      headingBlock("1. 배경 및 요약"),
      paragraphBlock(maskSensitiveData(report.background)),
      headingBlock("2. 결정 사항"),
      ...report.decisions.map((decision) => bulletBlock(maskSensitiveData(decision))),
    ];

    if (report.risks.length > 0) {
      children.push(headingBlock("3. 리스크 및 확인 사항"));
      children.push(...report.risks.map((risk) => bulletBlock(maskSensitiveData(risk))));
    }

    const estimateSectionNo = report.risks.length > 0 ? 4 : 3;
    children.push(headingBlock(`${estimateSectionNo}. 타당성·비용·리소스 추정 (기준 단가표)`));
    children.push(paragraphBlock(estimateSummary));

    if (report.visual.kind !== "none" && report.visual.previewUrl) {
      children.push(headingBlock(`${estimateSectionNo + 1}. 시각화 (${report.visual.title})`));
      children.push(imageBlock(report.visual.previewUrl));
    }

    return children;
  }

  private async postCreatePage(
    databaseId: string,
    titlePropertyName: string,
    runTitle: string,
    children: NotionBlock[],
  ): Promise<Response> {
    const requestBody: NotionCreatePageRequest = {
      parent: { database_id: databaseId },
      properties: {
        [titlePropertyName]: {
          title: [{ text: { content: `[OpsGate] ${runTitle}`.slice(0, 100) } }],
        },
      },
      children,
    };

    return fetchWithTimeout(NOTION_PAGES_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Notion-Version": NOTION_API_VERSION,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
    });
  }

  private async resolveTitlePropertyName(databaseId: string): Promise<string> {
    const cached = this.titlePropertyCache.get(databaseId);
    if (cached) {
      return cached;
    }

    let response: Response;
    try {
      response = await fetchWithTimeout(
        `${NOTION_DATABASES_ENDPOINT}/${encodeURIComponent(databaseId)}`,
        {
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Notion-Version": NOTION_API_VERSION,
          },
        },
      );
    } catch (err) {
      throw new AppError({
        code: "PUBLISH_PREFLIGHT_FAILED",
        httpStatus: 502,
        layer: "adapter:notion",
        internalMessage: `Notion DB metadata lookup failed before page creation: ${err instanceof Error ? err.message : String(err)}`,
        publicMessage: "Notion 데이터베이스 정보를 조회하지 못했습니다. 잠시 후 자동 재시도됩니다",
      });
    }

    if (!response.ok) {
      const errorSnippet = await readErrorSnippet(response);
      throw new AppError({
        code: "PUBLISH_PREFLIGHT_FAILED",
        httpStatus: 502,
        layer: "adapter:notion",
        internalMessage: `Notion DB metadata API ${response.status}: ${errorSnippet}`,
        publicMessage: "Notion 데이터베이스 정보를 조회하지 못했습니다. 잠시 후 자동 재시도됩니다",
      });
    }

    const schema = (await response.json()) as NotionDatabaseSchemaResponse;
    const entry = Object.entries(schema.properties ?? {}).find(([, prop]) => prop.type === "title");
    const resolvedName = entry?.[0] ?? "Name";

    this.titlePropertyCache.set(databaseId, resolvedName);
    return resolvedName;
  }
}
