import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { CreateProjectInput, ProjectOpsLinks, ProjectRecord } from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { SqliteClientService } from "../sqlite-client.service.js";
import type { ProjectRow } from "../types/database-rows.types.js";

const OPS_LINK_KEYS: ReadonlyArray<keyof ProjectOpsLinks> = [
  "grafanaUrl",
  "logsUrl",
  "costUrl",
  "infraUrl",
  "runbookUrl",
];

function compactOpsLinks(links: ProjectOpsLinks | undefined): ProjectOpsLinks {
  const result: ProjectOpsLinks = {};
  if (!links) {
    return result;
  }

  for (const key of OPS_LINK_KEYS) {
    const value = links[key]?.trim();
    if (value) {
      result[key] = value;
    }
  }

  return result;
}

function serializeOpsLinks(links: ProjectOpsLinks | undefined): string | null {
  const compacted = compactOpsLinks(links);
  return Object.keys(compacted).length > 0 ? JSON.stringify(compacted) : null;
}

function parseOpsLinks(raw: string | null | undefined): ProjectOpsLinks {
  if (!raw) {
    return {};
  }

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const result: ProjectOpsLinks = {};
    for (const key of OPS_LINK_KEYS) {
      const value = parsed[key];
      if (typeof value === "string" && value.trim().length > 0) {
        result[key] = value.trim();
      }
    }
    return result;
  } catch {
    return {};
  }
}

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

  findBySlug(slug: string): ProjectRecord | null {
    const row = this.sqlite.db
      .prepare("SELECT * FROM projects WHERE slug = ?")
      .get(slug) as ProjectRow | undefined;

    return row ? this.mapRow(row) : null;
  }

  findByIdOrSlug(ref: string): ProjectRecord | null {
    const trimmed = ref.trim();
    if (!trimmed) {
      return null;
    }

    return this.findById(trimmed) ?? this.findBySlug(trimmed);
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
        `INSERT INTO projects (id, slug, name, description, discord_channel_id, notion_database_id, jira_project_key, repo_url, ops_links_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        serializeOpsLinks(input.opsLinks),
        now,
      );

    return this.findById(id)!;
  }

  updateOpsLinks(projectId: string, nextLinks: ProjectOpsLinks): ProjectRecord {
    const existing = this.findById(projectId);
    if (!existing) {
      throw new AppError({
        code: "PROJECT_NOT_FOUND",
        httpStatus: 404,
        layer: "db:projects",
        internalMessage: `Project not found: ${projectId}`,
        publicMessage: "프로젝트를 찾을 수 없습니다",
      });
    }

    this.sqlite.db
      .prepare("UPDATE projects SET ops_links_json = ? WHERE id = ?")
      .run(serializeOpsLinks(nextLinks), projectId);

    return this.findById(projectId)!;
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
      opsLinks: parseOpsLinks(row.ops_links_json),
      createdAt: row.created_at,
    };
  }
}
