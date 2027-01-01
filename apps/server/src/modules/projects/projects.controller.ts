import { Body, Controller, Get, Inject, Param, Patch, Post } from "@nestjs/common";
import { ApiBody, ApiCookieAuth, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import {
  CreateProjectInputSchema,
  UpdateProjectOpsLinksInputSchema,
  type ProjectOpsLinks,
} from "@opsgate/shared";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { AppError } from "../../common/errors/app.error.js";
import { assertSafeExternalUrl } from "../../common/utils/url-safety.util.js";
import { parseOrThrow } from "../../common/utils/validation.util.js";
import { ProjectsRepository } from "../../database/repositories/projects.repository.js";
import { CreateProjectDto, ProjectOpsLinksDto } from "./projects.dto.js";

const OPS_LINK_FIELDS: ReadonlyArray<keyof ProjectOpsLinks> = [
  "grafanaUrl",
  "logsUrl",
  "costUrl",
  "infraUrl",
  "runbookUrl",
];

function assertSafeUrlOrThrow(rawUrl: string, publicMessage: string): void {
  try {
    assertSafeExternalUrl(rawUrl);
  } catch (err) {
    throw new AppError({
      code: "SSRF_BLOCKED",
      httpStatus: 400,
      layer: "controller:projects",
      internalMessage: err instanceof Error ? err.message : String(err),
      publicMessage,
    });
  }
}

function validateOpsLinks(links: ProjectOpsLinks | undefined): void {
  if (!links) {
    return;
  }

  for (const field of OPS_LINK_FIELDS) {
    const value = links[field];
    if (value && value.length > 0) {
      assertSafeUrlOrThrow(
        value,
        `허용되지 않는 운영 링크 URL입니다 (${field}: 공개 http/https 주소만 허용)`,
      );
    }
  }
}

@ApiTags("Projects")
@ApiCookieAuth()
@Controller("api/projects")
export class ProjectsController {
  constructor(@Inject(ProjectsRepository) private readonly projects: ProjectsRepository) {}

  @Get()
  @Roles("owner", "approver", "developer", "viewer")
  @ApiOperation({ summary: "등록된 프로젝트 목록 조회 (멀티 프로젝트 격리)" })
  list() {
    return { projects: this.projects.list() };
  }

  @Post()
  @Roles("owner")
  @ApiBody({ type: CreateProjectDto })
  @ApiOperation({ summary: "새 프로젝트 등록 (owner 전용, repoUrl·opsLinks SSRF 차단 포함)" })
  create(@Body() body: unknown) {
    const input = parseOrThrow(CreateProjectInputSchema, body, {
      layer: "controller:projects",
      publicMessage: "프로젝트 입력 형식이 올바르지 않습니다 (slug: 영문 소문자·숫자·하이픈)",
    });

    if (input.repoUrl && input.repoUrl.trim().length > 0) {
      assertSafeUrlOrThrow(
        input.repoUrl.trim(),
        "허용되지 않는 저장소 URL입니다 (내부망·로컬 주소 차단)",
      );
    }

    validateOpsLinks(input.opsLinks);

    return { project: this.projects.create(input) };
  }

  @Patch(":id/ops-links")
  @Roles("owner", "developer")
  @ApiParam({ name: "id", type: String, description: "운영 링크를 수정할 프로젝트 ID" })
  @ApiBody({ type: ProjectOpsLinksDto })
  @ApiOperation({
    summary: "프로젝트 외부 관제 바로가기 링크 수정 (owner·developer 전용, 생략 필드는 유지 · 빈 문자열/null은 삭제)",
  })
  updateOpsLinks(@Param("id") projectId: string, @Body() body: unknown) {
    const existing = this.projects.findById(projectId);
    if (!existing) {
      throw new AppError({
        code: "PROJECT_NOT_FOUND",
        httpStatus: 404,
        layer: "controller:projects",
        internalMessage: `Project not found on ops-links update: ${projectId}`,
        publicMessage: "프로젝트를 찾을 수 없습니다",
      });
    }

    const parsed = parseOrThrow(UpdateProjectOpsLinksInputSchema, body, {
      layer: "controller:projects",
      publicMessage: "운영 링크 입력 형식이 올바르지 않습니다",
    });

    validateOpsLinks(parsed);

    const rawBody = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const merged: ProjectOpsLinks = { ...existing.opsLinks };

    for (const field of OPS_LINK_FIELDS) {
      if (!(field in rawBody) || rawBody[field] === undefined) {
        continue;
      }

      const nextValue = parsed[field];
      if (nextValue) {
        merged[field] = nextValue;
      } else {
        delete merged[field];
      }
    }

    return { project: this.projects.updateOpsLinks(projectId, merged) };
  }
}
