import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { UserRole } from "@opsgate/shared";
import { ROLES_KEY, SESSION_COOKIE_NAME } from "../constants/auth.constants.js";
import { AppError } from "../errors/app.error.js";
import type { AuthenticatedRequest } from "../types/http.types.js";
import { parseCookies } from "../utils/cookie.util.js";
import { SessionsRepository } from "../../database/repositories/sessions.repository.js";

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(SessionsRepository) private readonly sessions: SessionsRepository,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];

    if (!token) {
      throw new AppError({
        code: "AUTH_REQUIRED",
        httpStatus: 401,
        layer: "guard:auth",
        internalMessage: `Missing session cookie on ${req.method} ${req.url}`,
        publicMessage: "로그인이 필요합니다",
      });
    }

    const user = this.sessions.findUserByToken(token);

    if (!user) {
      throw new AppError({
        code: "AUTH_INVALID_SESSION",
        httpStatus: 401,
        layer: "guard:auth",
        internalMessage: `Invalid or expired session token on ${req.method} ${req.url}`,
        publicMessage: "세션이 만료되었거나 유효하지 않습니다",
      });
    }

    req.user = user;

    if (!requiredRoles.includes(user.role)) {
      throw new AppError({
        code: "RBAC_FORBIDDEN",
        httpStatus: 403,
        layer: "guard:rbac",
        internalMessage: `User ${user.id} (${user.role}) forbidden on ${req.method} ${req.url}; required=${requiredRoles.join(",")}`,
        publicMessage: "해당 작업을 수행할 권한이 없습니다",
      });
    }

    return true;
  }
}
