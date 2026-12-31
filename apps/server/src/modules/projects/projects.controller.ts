import { Body, Controller, Get, Inject, Post } from "@nestjs/common";
import { ApiBody, ApiCookieAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CreateProjectInputSchema } from "@opsgate/shared";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { AppError } from "../../common/errors/app.error.js";
import { assertSafeExternalUrl } from "../../common/utils/url-safety.util.js";
import { parseOrThrow } from "../../common/utils/validation.util.js";
import { ProjectsRepository } from "../../database/repositories/projects.repository.js";
import { CreateProjectDto } from "./projects.dto.js";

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
  @ApiOperation({ summary: "새 프로젝트 등록 (owner 전용, repoUrl SSRF 차단 포함)" })
  create(@Body() body: unknown) {
    const input = parseOrThrow(CreateProjectInputSchema, body, {
      layer: "controller:projects",
      publicMessage: "프로젝트 입력 형식이 올바르지 않습니다 (slug: 영문 소문자·숫자·하이픈)",
    });

    if (input.repoUrl && input.repoUrl.trim().length > 0) {
      try {
        assertSafeExternalUrl(input.repoUrl.trim());
      } catch (err) {
        throw new AppError({
          code: "SSRF_BLOCKED",
          httpStatus: 400,
          layer: "controller:projects",
          internalMessage: err instanceof Error ? err.message : String(err),
          publicMessage: "허용되지 않는 저장소 URL입니다 (내부망·로컬 주소 차단)",
        });
      }
    }

    return { project: this.projects.create(input) };
  }
}
