import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import { ApiBody, ApiCookieAuth, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import { CreateUserInputSchema, UpdateUserDiscordInputSchema, UpdateUserRoleInputSchema } from "@opsgate/shared";
import { Roles } from "../../common/decorators/roles.decorator.js";
import type { AuthenticatedRequest } from "../../common/types/http.types.js";
import { parseOrThrow } from "../../common/utils/validation.util.js";
import { CreateUserDto, UpdateUserDiscordDto, UpdateUserRoleDto } from "./auth.dto.js";
import { AuthService } from "./auth.service.js";

@ApiTags("Auth & RBAC")
@ApiCookieAuth()
@Controller("api/users")
@Roles("owner")
export class UsersController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Get()
  @ApiOperation({ summary: "계정 목록 조회 (owner 전용)" })
  listUsers() {
    return { users: this.auth.listUsers() };
  }

  @Post()
  @ApiBody({ type: CreateUserDto })
  @ApiOperation({ summary: "어드민에서 새 계정 생성 및 권한(owner/approver/viewer) 부여 (owner 전용)" })
  createUser(@Body() body: unknown) {
    const input = parseOrThrow(CreateUserInputSchema, body, {
      layer: "controller:users",
      publicMessage: "계정 생성 입력값이 올바르지 않습니다 (비밀번호 최소 10자)",
    });

    return { user: this.auth.createManagedUser(input) };
  }

  @Patch(":id/role")
  @ApiParam({ name: "id", description: "권한을 변경할 사용자 ID", example: "usr_example" })
  @ApiBody({ type: UpdateUserRoleDto })
  @ApiOperation({ summary: "기존 계정의 권한 변경 (owner 전용)" })
  updateRole(@Param("id") id: string, @Body() body: unknown) {
    const input = parseOrThrow(UpdateUserRoleInputSchema, body, {
      layer: "controller:users",
      publicMessage: "유효하지 않은 권한 값입니다",
    });

    return { user: this.auth.updateManagedUserRole(id, input.role) };
  }

  @Patch(":id/discord")
  @ApiParam({ name: "id", description: "Discord 사용자 ID를 연결·해제할 사용자 ID", example: "usr_example" })
  @ApiBody({ type: UpdateUserDiscordDto })
  @ApiOperation({ summary: "계정의 Discord 사용자 ID 연결/해제 (자기 승인 판별 및 역할 검증용, owner 전용)" })
  updateDiscordId(@Param("id") id: string, @Body() body: unknown) {
    const input = parseOrThrow(UpdateUserDiscordInputSchema, body, {
      layer: "controller:users",
      publicMessage: "Discord 사용자 ID는 17~20자리 숫자이거나 null이어야 합니다",
    });

    return { user: this.auth.updateManagedUserDiscordId(id, input.discordUserId) };
  }

  @Delete(":id")
  @ApiParam({ name: "id", description: "삭제할 사용자 ID", example: "usr_example" })
  @ApiOperation({ summary: "기존 계정 삭제 및 세션 즉시 만료 (owner 전용, 본인·마지막 owner 삭제 차단)" })
  deleteUser(@Param("id") id: string, @Req() req: AuthenticatedRequest) {
    return { user: this.auth.deleteManagedUser(id, req.user!.id) };
  }
}
