import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { CreateProjectInput, ProjectRecord } from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { SqliteClientService } from "../sqlite-client.service.js";
import type { ProjectRow } from "../types/database-rows.types.js";

@Injectable()
export class ProjectsRepository {
  constructor(@Inject(SqliteClientService) private readonly sqlite: SqliteClientService) {}

  list(): ProjectRecord[] {
    const rows = this.sqlite.db
      .prepare("SELECT * FROM projects ORDER BY created_at ASC")
      .all() as unknown as ProjectRow[];

    return rows.map((row) => this.mapRow(row));
  }

  findById(id: string): ProjectRecord | null {
    const row = this.sqlite.db
      .prepare("SELECT * FROM projects WHERE id = ?")
      .get(id) as ProjectRow | undefined;

    return row ? this.mapRow(row) : null;
  }

  create(input: CreateProjectInput): ProjectRecord {
    const existing = this.sqlite.db
      .prepare("SELECT id FROM projects WHERE slug = ?")
      .get(input.slug);

    if (existing) {
      throw new AppError({
        code: "PROJECT_SLUG_DUPLICATE",
        httpStatus: 409,
        layer: "db:projects",
        internalMessage: `Project slug already exists: ${input.slug}`,
        publicMessage: "이미 존재하는 프로젝트 slug입니다",
      });
    }

    const id = `proj_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    this.sqlite.db
      .prepare(
        `INSERT INTO projects (id, slug, name, description, discord_channel_id, notion_database_id, jira_project_key, repo_url, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.slug,
        input.name,
        input.description ?? "",
        input.discordChannelId ?? null,
        input.notionDatabaseId ?? null,
        input.jiraProjectKey ?? null,
        input.repoUrl ?? null,
        now,
      );

    return this.findById(id)!;
  }

  private mapRow(row: ProjectRow): ProjectRecord {
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description ?? "",
      discordChannelId: row.discord_channel_id ?? null,
      notionDatabaseId: row.notion_database_id ?? null,
      jiraProjectKey: row.jira_project_key ?? null,
      repoUrl: row.repo_url ?? null,
      createdAt: row.created_at,
    };
  }
}
