import type { ActionItem, RunRecord } from "@opsgate/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JiraTrackerAdapter } from "../../../src/integrations/jira/jira-tracker.adapter.js";

const SAMPLE_RUN: RunRecord = {
  id: "run_jira_test",
  projectId: "proj_default",
  source: "discord",
  channelId: "123456789012345678",
  threadId: "thread-jira-1",
  title: "결제 웹훅 500 오류",
  payloadHash: "hash_jira_1",
  status: "approved",
  messages: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const SAMPLE_ITEM: ActionItem = {
  title: "결제 웹훅 재시도 보강",
  description: "타임아웃 발생 시 지수 백오프로 재시도합니다.",
  ownerRole: "BE",
  priority: "High",
};

describe("JiraTrackerAdapter", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("auto-detects localized Task issue type ID via createmeta and caches per project", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            issueTypes: [
              { id: "10051", name: "에픽", untranslatedName: "Epic", subtask: false },
              { id: "10052", name: "Subtask", untranslatedName: "Subtask", subtask: true },
              { id: "10053", name: "작업", untranslatedName: "Task", subtask: false },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ key: "OPSG-1" }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ key: "OPSG-2" }), { status: 201 }));

    const adapter = new JiraTrackerAdapter(
      "https://example.atlassian.net",
      "ops@example.com",
      "token-value",
      "OPSG",
    );

    const first = await adapter.createTicket(SAMPLE_RUN, SAMPLE_ITEM, "https://notion.so/page");
    const second = await adapter.createTicket(SAMPLE_RUN, SAMPLE_ITEM);

    expect(first).toEqual({ key: "OPSG-1", url: "https://example.atlassian.net/browse/OPSG-1" });
    expect(second).toEqual({ key: "OPSG-2", url: "https://example.atlassian.net/browse/OPSG-2" });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const createPayload = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
      fields: {
        project: { key: string };
        issuetype: { id?: string; name?: string };
        description: {
          content: Array<{ content: Array<{ text: string; marks?: Array<{ type: string; attrs: { href: string } }> }> }>;
        };
      };
    };
    expect(createPayload.fields.project.key).toBe("OPSG");
    expect(createPayload.fields.issuetype).toEqual({ id: "10053" });
    const notionParagraph = createPayload.fields.description.content.at(-1);
    expect(notionParagraph?.content[1]).toEqual({
      type: "text",
      text: "https://notion.so/page",
      marks: [{ type: "link", attrs: { href: "https://notion.so/page" } }],
    });
  });

  it("refreshes cached issue type once on 400 and propagates createmeta rate-limit errors", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ values: [{ id: "10012", name: "Idea", untranslatedName: "Idea" }] }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ key: "DISC-1" }), { status: 201 }))
      .mockResolvedValueOnce(new Response("invalid issuetype", { status: 400 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ values: [{ id: "10099", name: "Task", untranslatedName: "Task" }] }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ key: "DISC-2" }), { status: 201 }))
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }));

    const adapter = new JiraTrackerAdapter(
      "https://example.atlassian.net",
      "ops@example.com",
      "token-value",
      "DISC",
    );

    const first = await adapter.createTicket(SAMPLE_RUN, SAMPLE_ITEM);
    expect(first.key).toBe("DISC-1");

    const retried = await adapter.createTicket(SAMPLE_RUN, SAMPLE_ITEM);
    expect(retried.key).toBe("DISC-2");

    await expect(adapter.createTicket(SAMPLE_RUN, SAMPLE_ITEM, undefined, { projectKey: "OTHER" })).rejects.toThrow(
      /Jira createmeta API 429/,
    );
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("omits empty description paragraphs in ADF and fails clearly when createmeta has no issue types", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ issueTypes: [{ id: "10053", name: "작업", untranslatedName: "Task" }] }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ key: "OPSG-9" }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ issueTypes: [] }), { status: 200 }));

    const adapter = new JiraTrackerAdapter(
      "https://example.atlassian.net",
      "ops@example.com",
      "token-value",
      "OPSG",
    );

    const emptyDescItem: ActionItem = { ...SAMPLE_ITEM, description: "   ", ownerRole: "" };
    const created = await adapter.createTicket(SAMPLE_RUN, emptyDescItem);
    expect(created.key).toBe("OPSG-9");

    const createPayload = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
      fields: { description: { content: Array<{ content: Array<{ text: string }> }> } };
    };
    const allTexts = createPayload.fields.description.content.flatMap((p) => p.content.map((n) => n.text));
    expect(allTexts.every((t) => t.trim().length > 0)).toBe(true);
    expect(allTexts).toHaveLength(1);

    await expect(adapter.createTicket(SAMPLE_RUN, SAMPLE_ITEM, undefined, { projectKey: "EMPTY" })).rejects.toThrow(
      /no creatable issue types/,
    );
  });
});
