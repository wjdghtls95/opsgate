export interface JiraAdfTextNode {
  type: "text";
  text: string;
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

export interface JiraCreateIssueRequest {
  fields: {
    project: { key: string };
    summary: string;
    issuetype: { name: string };
    description: JiraAdfDocument;
  };
}

export interface JiraCreateIssueResponse {
  key: string;
}
