import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { CreateUserInputSchema, UpdateUserRoleInputSchema } from "@opsgate/shared";
import { Roles } from "../../common/decorators/roles.decorator.js";
import type { AuthenticatedRequest } from "../../common/types/http.types.js";
import { parseOrThrow } from "../../common/utils/validation.util.js";
import { AuthService } from "./auth.service.js";

@ApiTags("Auth & RBAC")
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
  @ApiOperation({ summary: "어드민에서 새 계정 생성 및 권한(owner/approver/viewer) 부여 (owner 전용)" })
  createUser(@Body() body: unknown) {
    const input = parseOrThrow(CreateUserInputSchema, body, {
      layer: "controller:users",
      publicMessage: "계정 생성 입력값이 올바르지 않습니다 (비밀번호 최소 10자)",
    });

    return { user: this.auth.createManagedUser(input) };
  }

  @Patch(":id/role")
  @ApiOperation({ summary: "기존 계정의 권한 변경 (owner 전용)" })
  updateRole(@Param("id") id: string, @Body() body: unknown) {
    const input = parseOrThrow(UpdateUserRoleInputSchema, body, {
      layer: "controller:users",
      publicMessage: "유효하지 않은 권한 값입니다",
    });

    return { user: this.auth.updateManagedUserRole(id, input.role) };
  }

  @Delete(":id")
  @ApiOperation({ summary: "기존 계정 삭제 및 세션 즉시 만료 (owner 전용, 본인·마지막 owner 삭제 차단)" })
  deleteUser(@Param("id") id: string, @Req() req: AuthenticatedRequest) {
    return { user: this.auth.deleteManagedUser(id, req.user!.id) };
  }
}
