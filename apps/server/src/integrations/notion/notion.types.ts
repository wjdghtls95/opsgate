export interface NotionRichTextItem {
  type: "text";
  text: {
    content: string;
  };
}

export interface NotionHeadingBlock {
  object: "block";
  type: "heading_2";
  heading_2: {
    rich_text: NotionRichTextItem[];
  };
}

export interface NotionParagraphBlock {
  object: "block";
  type: "paragraph";
  paragraph: {
    rich_text: NotionRichTextItem[];
  };
}

export interface NotionBulletedListBlock {
  object: "block";
  type: "bulleted_list_item";
  bulleted_list_item: {
    rich_text: NotionRichTextItem[];
  };
}

export interface NotionImageBlock {
  object: "block";
  type: "image";
  image: {
    type: "external";
    external: {
      url: string;
    };
  };
}

export type NotionBlock =
  | NotionHeadingBlock
  | NotionParagraphBlock
  | NotionBulletedListBlock
  | NotionImageBlock;

export interface NotionTitlePropertyValue {
  title: Array<{ text: { content: string } }>;
}

export interface NotionDatabaseSchemaResponse {
  properties?: Record<string, { type?: string }>;
}

export interface NotionCreatePageRequest {
  parent: {
    database_id: string;
  };
  properties: Record<string, NotionTitlePropertyValue>;
  children: NotionBlock[];
}

export interface NotionCreatePageResponse {
  id: string;
  url: string;
}
