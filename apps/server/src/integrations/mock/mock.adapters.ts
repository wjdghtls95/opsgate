import { randomUUID } from "node:crypto";
import type { ActionItem, AnalysisReport, RunRecord } from "@opsgate/shared";
import type {
  CreatedDocPage,
  CreatedTicket,
  DocsAdapter,
  DocsTargetOptions,
  MessengerAdapter,
  MessengerMessage,
  SendMessageResult,
  ThreadMessage,
  TrackerAdapter,
  TrackerTargetOptions,
} from "../integrations.types.js";

export interface SentMockMessage extends MessengerMessage {
  messageId: string;
  sentAt: string;
}

export interface CreatedMockPage extends CreatedDocPage {
  title: string;
  databaseId?: string;
}

export interface CreatedMockTicket {
  key: string;
  url: string;
  projectKey: string;
  summary: string;
  notionUrl?: string;
}

export class MockMessengerAdapter implements MessengerAdapter {
  readonly name = "mock-messenger";
  readonly isLive = false;
  readonly sentMessages: SentMockMessage[] = [];
  failNextCount = 0;

  async sendMessage(msg: MessengerMessage): Promise<SendMessageResult> {
    if (this.failNextCount > 0) {
      this.failNextCount -= 1;
      throw new Error("Simulated messenger 429 rate limit error");
    }

    const messageId = `mock_msg_${randomUUID().slice(0, 8)}`;
    this.sentMessages.push({ ...msg, messageId, sentAt: new Date().toISOString() });

    return { messageId };
  }

  async readThread(): Promise<ThreadMessage[]> {
    return [
      {
        author: "cs-lead",
        content: "이번 주 반납 연기 및 주소 변경 문의가 45건으로 지난주 28건보다 크게 늘었습니다.",
        timestamp: new Date().toISOString(),
      },
    ];
  }
}

export class MockDocsAdapter implements DocsAdapter {
  readonly name = "mock-notion";
  readonly isLive = false;
  readonly pages: CreatedMockPage[] = [];

  async createSummaryPage(
    run: RunRecord,
    _report: AnalysisReport,
    target?: DocsTargetOptions,
  ): Promise<CreatedDocPage> {
    const id = `mock_page_${randomUUID().slice(0, 8)}`;
    const url = `https://notion.so/mock/${id}`;

    this.pages.push({ id, url, title: run.title, databaseId: target?.databaseId });

    return { id, url };
  }
}

export class MockTrackerAdapter implements TrackerAdapter {
  readonly name = "mock-jira";
  readonly isLive = false;
  private sequence = 100;
  readonly tickets: CreatedMockTicket[] = [];

  async createTicket(
    _run: RunRecord,
    item: ActionItem,
    notionUrl?: string,
    target?: TrackerTargetOptions,
  ): Promise<CreatedTicket> {
    this.sequence += 1;
    const projectKey = target?.projectKey?.trim() || "OPS";
    const key = `${projectKey}-${this.sequence}`;
    const url = `https://jira.mock.local/browse/${key}`;

    this.tickets.push({ key, url, projectKey, summary: item.title, notionUrl });

    return { key, url };
  }
}
