import { deflateSync } from "node:zlib";
import { Inject, Injectable } from "@nestjs/common";
import type { IncomingThreadInput, TriageResult, VisualArtifact } from "@opsgate/shared";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import { ConfigService } from "../../config/config.service.js";

const NUMERIC_METRIC_PATTERN = /([가-힣a-zA-Z0-9_]{2,10})\s*(?::|은|는|이|가)?\s*(\d{1,6})\s*(?:건|명|원|%|회|시간)/g;
const FLOW_KEYWORDS = ["플로우", "흐름", "연동", "자동화", "아키텍처", "승인", "장애", "보안", "ERP", "배포"];

interface QuickChartDataset {
  label: string;
  data: number[];
  backgroundColor: string;
}

interface QuickChartConfig {
  type: "bar";
  data: {
    labels: string[];
    datasets: QuickChartDataset[];
  };
  options: {
    plugins: {
      legend: {
        display: boolean;
      };
    };
  };
}

function encodeKrokiDiagram(source: string): string {
  return deflateSync(Buffer.from(source, "utf8"))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function buildIncidentFlowMermaid(): string {
  return [
    "flowchart LR",
    '  A["이슈/경보 감지"] --> B["중복제거·원인분석"]',
    '  B --> C["격리 TDD 패치"]',
    '  C --> D{"위험도 게이트"}',
    '  D -->|"승인"| E["스테이징·배포"]',
    '  E --> F["Notion 히스토리 기록"]',
  ].join("\n");
}

function buildStandardFlowMermaid(): string {
  return [
    "flowchart LR",
    '  A["채팅 스레드 논의"] --> B["Triage·Analyst 요약"]',
    '  B --> C{"1클릭 승인 게이트"}',
    '  C -->|"승인"| D["Notion 문서 생성"]',
    '  C -->|"승인"| E["Jira 티켓 생성"]',
    '  D & E --> F["채팅 양방향 링크 회신"]',
  ].join("\n");
}

@Injectable()
export class VisualizerAgent {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  run(input: IncomingThreadInput, triage: TriageResult): VisualArtifact {
    const maskedTitle = maskSensitiveData(input.title);
    const maskedBody = maskSensitiveData(input.messages.map((message) => message.content).join(" "));
    const maskedFullText = `${maskedTitle} ${maskedBody}`;

    const chartArtifact = this.tryBuildChart(maskedTitle, maskedFullText);

    if (chartArtifact) {
      return chartArtifact;
    }

    if (this.shouldRenderFlowDiagram(triage, maskedFullText)) {
      return this.buildMermaidDiagram(maskedTitle, triage);
    }

    return {
      kind: "none",
      title: "시각화 생략",
      reason: "수치 비교나 구조 흐름이 없어 불필요한 차트 생성을 생략했습니다.",
    };
  }

  private tryBuildChart(title: string, fullText: string): VisualArtifact | null {
    const matches = [...fullText.matchAll(NUMERIC_METRIC_PATTERN)];

    if (matches.length < 2) {
      return null;
    }

    const metrics = new Map<string, number>();

    for (const match of matches) {
      if (metrics.size >= 6) {
        break;
      }

      metrics.set(match[1], Number(match[2]));
    }

    if (metrics.size < 2) {
      return null;
    }

    const labels = [...metrics.keys()];
    const data = [...metrics.values()];

    const chartConfig: QuickChartConfig = {
      type: "bar",
      data: {
        labels,
        datasets: [{ label: title.slice(0, 24), data, backgroundColor: "#2E6650" }],
      },
      options: {
        plugins: {
          legend: { display: true },
        },
      },
    };

    const source = JSON.stringify(chartConfig, null, 2);
    const previewUrl = `${this.config.value.quickChartBaseUrl}?w=640&h=360&c=${encodeURIComponent(JSON.stringify(chartConfig))}`;

    return {
      kind: "chart",
      title: `${title} 수치 비교 차트`,
      source,
      previewUrl,
      reason: `대화에서 수치 항목 ${labels.length}개(${labels.join(", ")})를 감지해 막대 차트를 생성했습니다.`,
    };
  }

  private shouldRenderFlowDiagram(triage: TriageResult, fullText: string): boolean {
    if (triage.category === "incident" || triage.category === "security" || triage.category === "feature_request") {
      return true;
    }

    return FLOW_KEYWORDS.some((keyword) => fullText.includes(keyword));
  }

  private buildMermaidDiagram(title: string, triage: TriageResult): VisualArtifact {
    const isIncidentOrSecurity = triage.category === "incident" || triage.category === "security";
    const mermaid = isIncidentOrSecurity ? buildIncidentFlowMermaid() : buildStandardFlowMermaid();
    const encoded = encodeKrokiDiagram(mermaid);
    const krokiBase = this.config.value.krokiBaseUrl.replace(/\/$/, "");

    return {
      kind: "mermaid",
      title: `${title} 처리 흐름도`,
      source: mermaid,
      previewUrl: `${krokiBase}/mermaid/svg/${encoded}`,
      reason: "연동·처리 흐름 논의로 판단해 Mermaid 다이어그램을 생성했습니다.",
    };
  }
}
