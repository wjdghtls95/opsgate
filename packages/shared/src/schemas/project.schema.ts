import { z } from "zod";

const DISCORD_SNOWFLAKE_RE = /^\d{17,20}$/;
const NOTION_DB_ID_RE =
  /^[0-9a-fA-F]{32}$|^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const optionalTrimmed = z
  .string()
  .transform((v) => v.trim())
  .optional();

const optionalLinkUrl = z
  .union([z.string().max(400), z.null()])
  .transform((v) => {
    if (v === null) {
      return undefined;
    }
    const trimmed = v.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  })
  .optional();

export const ProjectOpsLinksSchema = z.object({
  grafanaUrl: optionalLinkUrl,
  logsUrl: optionalLinkUrl,
  costUrl: optionalLinkUrl,
  infraUrl: optionalLinkUrl,
  runbookUrl: optionalLinkUrl,
});
export type ProjectOpsLinks = z.infer<typeof ProjectOpsLinksSchema>;

export const UpdateProjectOpsLinksInputSchema = ProjectOpsLinksSchema;
export type UpdateProjectOpsLinksInput = z.input<typeof UpdateProjectOpsLinksInputSchema>;

export const CreateProjectInputSchema = z.object({
  slug: z
    .string()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9-]+$/, "영문 소문자, 숫자, 하이픈만 허용됩니다"),
  name: z.string().min(1).max(80),
  description: z.string().max(400).default(""),
  discordChannelId: optionalTrimmed.refine(
    (v) => !v || DISCORD_SNOWFLAKE_RE.test(v),
    "Discord 채널 ID는 17~20자리 숫자(Snowflake)여야 합니다",
  ),
  notionDatabaseId: optionalTrimmed.refine(
    (v) => !v || NOTION_DB_ID_RE.test(v),
    "Notion Database ID는 32자리 16진수 또는 UUID 형식이어야 합니다",
  ),
  jiraProjectKey: z.string().max(30).optional(),
  repoUrl: z.string().max(240).optional(),
  opsLinks: ProjectOpsLinksSchema.optional(),
});
export type CreateProjectInput = z.infer<typeof CreateProjectInputSchema>;

export interface ProjectRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  discordChannelId: string | null;
  notionDatabaseId: string | null;
  jiraProjectKey: string | null;
  repoUrl: string | null;
  opsLinks: ProjectOpsLinks;
  createdAt: string;
}
