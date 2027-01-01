import { Body, Controller, Get, Inject, Patch, Post, Req, Res } from "@nestjs/common";
import { ApiBody, ApiCookieAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";
import { ChangePasswordInputSchema, InitialSetupInputSchema, LoginInputSchema } from "@opsgate/shared";
import { SESSION_COOKIE_NAME, SESSION_TTL_MS } from "../../common/constants/auth.constants.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import type { AuthenticatedRequest } from "../../common/types/http.types.js";
import { parseCookies } from "../../common/utils/cookie.util.js";
import { parseOrThrow } from "../../common/utils/validation.util.js";
import { ConfigService } from "../../config/config.service.js";
import { ChangePasswordDto, InitialSetupDto, LoginDto } from "./auth.dto.js";
import { AuthService } from "./auth.service.js";

@ApiTags("Auth & RBAC")
@Controller("api/auth")
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  @Get("setup-status")
  @ApiOperation({ summary: "최초 최고 관리자(owner) 설정 필요 여부 조회 (공개 엔드포인트)" })
  setupStatus(@Req() req: Request) {
    const clientIp = req.ip || req.socket.remoteAddress || "";
    const hasForwardedHeader = Boolean(req.headers["x-forwarded-for"] || req.headers["forwarded"]);
    return this.auth.getSetupStatus(clientIp, hasForwardedHeader);
  }

  @Post("setup")
  @ApiBody({ type: InitialSetupDto })
  @ApiOperation({ summary: "DB가 비어 있을 때 최초 owner 1명 생성 후 자동 로그인 (1명 생성 즉시 영구 잠금)" })
  completeSetup(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const input = parseOrThrow(InitialSetupInputSchema, body, {
      layer: "controller:auth",
      publicMessage: "최초 관리자 이메일과 비밀번호(최소 10자)를 확인해 주세요",
    });

    const clientIp = req.ip || req.socket.remoteAddress || "";
    const hasForwardedHeader = Boolean(req.headers["x-forwarded-for"] || req.headers["forwarded"]);
    const { user, rawToken } = this.auth.completeInitialSetup(input, clientIp, hasForwardedHeader);

    res.cookie(SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: this.config.value.cookieSecure,
      path: "/",
      maxAge: SESSION_TTL_MS,
    });

    return { user };
  }

  @Post("login")
  @ApiBody({ type: LoginDto })
  @ApiOperation({ summary: "이메일/비밀번호 로그인 (HttpOnly 세션 쿠키 발급, 브루트포스 방어)" })
  login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const input = parseOrThrow(LoginInputSchema, body, {
      layer: "controller:auth",
      publicMessage: "이메일과 비밀번호 형식을 확인해 주세요",
    });

    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    const { user, rawToken } = this.auth.login(input.email, input.password, clientIp);

    res.cookie(SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: this.config.value.cookieSecure,
      path: "/",
      maxAge: SESSION_TTL_MS,
    });

    return { user };
  }

  @Post("logout")
  @ApiOperation({ summary: "현재 세션 로그아웃 및 쿠키 삭제" })
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const cookies = parseCookies(req.headers.cookie);

    this.auth.logout(cookies[SESSION_COOKIE_NAME]);
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: "lax",
      secure: this.config.value.cookieSecure,
      path: "/",
    });

    return { ok: true };
  }

  @Get("me")
  @Roles("owner", "approver", "developer", "viewer")
  @ApiCookieAuth()
  @ApiOperation({ summary: "현재 로그인된 사용자와 권한 조회" })
  me(@Req() req: AuthenticatedRequest) {
    return { user: req.user };
  }

  @Patch("password")
  @Roles("owner")
  @ApiCookieAuth()
  @ApiBody({ type: ChangePasswordDto })
  @ApiOperation({ summary: "최고 관리자(owner) 본인 비밀번호 변경 및 타 세션 무효화 (owner 전용)" })
  changeOwnPassword(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const input = parseOrThrow(ChangePasswordInputSchema, body, {
      layer: "controller:auth",
      publicMessage: "현재 비밀번호와 새 비밀번호(최소 10자)를 확인해 주세요",
    });

    const cookies = parseCookies(req.headers.cookie);

    this.auth.changeOwnPassword(
      req.user!.id,
      input.currentPassword,
      input.newPassword,
      cookies[SESSION_COOKIE_NAME],
    );

    return { ok: true };
  }
}
