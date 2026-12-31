export interface JiraAdfLinkMark {
  type: "link";
  attrs: {
    href: string;
  };
}

export interface JiraAdfTextNode {
  type: "text";
  text: string;
  marks?: JiraAdfLinkMark[];
}

export interface JiraAdfParagraphNode {
  type: "paragraph";
  content: JiraAdfTextNode[];
}

export interface JiraAdfDocument {
  type: "doc";
  version: 1;
  content: JiraAdfParagraphNode[];
}

export type JiraIssueTypeSelector = { id: string } | { name: string };

export interface JiraCreateIssueRequest {
  fields: {
    project: { key: string };
    summary: string;
    issuetype: JiraIssueTypeSelector;
    description: JiraAdfDocument;
  };
}

export interface JiraCreateIssueResponse {
  key: string;
}

export interface JiraCreateMetaIssueType {
  id?: string;
  name?: string;
  untranslatedName?: string;
  subtask?: boolean;
}

export interface JiraCreateMetaIssueTypesResponse {
  issueTypes?: JiraCreateMetaIssueType[];
  values?: JiraCreateMetaIssueType[];
}
