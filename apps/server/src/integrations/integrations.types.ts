import type { AnalysisReport, RunRecord } from "@opsgate/shared";

export interface ApprovalButtonPayload {
  runId: string;
  payloadHash: string;
}

export interface MessengerMessage {
  channelId: string;
  threadId?: string;
  content: string;
  imageUrl?: string;
  approvalButtons?: ApprovalButtonPayload;
}

export interface SendMessageResult {
  messageId: string;
}

export interface ThreadMessage {
  author: string;
  content: string;
  timestamp?: string;
}

export interface CreatedDocPage {
  id: string;
  url: string;
}

export interface CreatedTicketsResult {
  keys: string[];
  urls: string[];
}

export interface MessengerAdapter {
  readonly name: string;
  readonly isLive: boolean;
  sendMessage(msg: MessengerMessage): Promise<SendMessageResult>;
  readThread(channelId: string, threadId: string): Promise<ThreadMessage[]>;
}

export interface DocsAdapter {
  readonly name: string;
  readonly isLive: boolean;
  createSummaryPage(run: RunRecord, report: AnalysisReport): Promise<CreatedDocPage>;
}

export interface TrackerAdapter {
  readonly name: string;
  readonly isLive: boolean;
  createTickets(run: RunRecord, report: AnalysisReport, notionUrl?: string): Promise<CreatedTicketsResult>;
}

export interface LlmProvider {
  readonly name: string;
  readonly isLive: boolean;
  completeJson<T>(systemPrompt: string, userPrompt: string, fallback: () => T): Promise<T>;
}
