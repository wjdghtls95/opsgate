import { z } from "zod";

export const CreateProjectInputSchema = z.object({
  slug: z
    .string()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9-]+$/, "영문 소문자, 숫자, 하이픈만 허용됩니다"),
  name: z.string().min(1).max(80),
  description: z.string().max(400).default(""),
  discordChannelId: z.string().max(80).optional(),
  notionDatabaseId: z.string().max(80).optional(),
  jiraProjectKey: z.string().max(30).optional(),
  repoUrl: z.string().max(240).optional(),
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
  createdAt: string;
}
