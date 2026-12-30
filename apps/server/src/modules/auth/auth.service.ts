import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import type { CreateUserInput, UserPublic, UserRole } from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { RateLimitService } from "../../common/services/rate-limit.service.js";
import { hashPassword, verifyPassword } from "../../common/utils/password.util.js";
import { ConfigService } from "../../config/config.service.js";
import { SessionsRepository } from "../../database/repositories/sessions.repository.js";
import { UsersRepository } from "../../database/repositories/users.repository.js";

export interface LoginSessionResult {
  user: UserPublic;
  rawToken: string;
  expiresAt: string;
}

@Injectable()
export class AuthService implements OnModuleInit {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(UsersRepository) private readonly users: UsersRepository,
    @Inject(SessionsRepository) private readonly sessions: SessionsRepository,
    @Inject(RateLimitService) private readonly rateLimit: RateLimitService,
  ) {}

  onModuleInit(): void {
    this.ensureBootstrapOwner();
  }

  /**
   * Creates the single initial super-admin (`owner`) only when the users table is empty.
   * All subsequent accounts are created by an owner inside Admin with explicit RBAC roles.
   */
  ensureBootstrapOwner(): UserPublic | null {
    if (this.users.count() > 0) {
      return null;
    }

    return this.users.create({
      email: this.config.value.bootstrapEmail,
      name: "Bootstrap Owner",
      role: "owner",
      passwordHash: hashPassword(this.config.value.bootstrapPassword),
    });
  }

  login(email: string, password: string, clientIp: string): LoginSessionResult {
    const normalizedEmail = email.trim().toLowerCase();
    const limitKey = `${clientIp}:${normalizedEmail}`;
    const enforceRateLimit = !this.config.value.disableLoginRateLimit;

    if (enforceRateLimit) {
      const check = this.rateLimit.check(limitKey);

      if (!check.allowed) {
        throw new AppError({
          code: "AUTH_RATE_LIMITED",
          httpStatus: 429,
          layer: "service:auth",
          internalMessage: `Login brute-force lock triggered for ${limitKey}, retryAfter=${check.retryAfterSec}s`,
          publicMessage: `로그인 시도가 너무 많습니다. ${check.retryAfterSec}초 후 다시 시도하세요`,
        });
      }
    }

    const user = this.users.findByEmail(normalizedEmail);

    if (!user || !verifyPassword(password, user.passwordHash)) {
      if (enforceRateLimit) {
        this.rateLimit.recordFailure(limitKey);
      }

      throw new AppError({
        code: "AUTH_INVALID_CREDENTIALS",
        httpStatus: 401,
        layer: "service:auth",
        internalMessage: `Invalid login credentials from ${clientIp}`,
        publicMessage: "이메일 또는 비밀번호가 올바르지 않습니다",
      });
    }

    if (enforceRateLimit) {
      this.rateLimit.reset(limitKey);
    }

    const session = this.sessions.create(user.id);

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        createdAt: user.createdAt,
      },
      rawToken: session.rawToken,
      expiresAt: session.expiresAt,
    };
  }

  logout(rawToken: string | undefined): void {
    if (rawToken) {
      this.sessions.deleteByToken(rawToken);
    }
  }

  createManagedUser(input: CreateUserInput): UserPublic {
    return this.users.create({
      email: input.email,
      name: input.name,
      role: input.role,
      passwordHash: hashPassword(input.password),
    });
  }

  updateManagedUserRole(userId: string, role: UserRole): UserPublic {
    return this.users.updateRole(userId, role);
  }

  deleteManagedUser(targetUserId: string, actorUserId: string): UserPublic {
    return this.users.deleteById(targetUserId, actorUserId);
  }

  changeOwnPassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    currentRawToken?: string,
  ): void {
    const user = this.users.findWithSecretById(userId);

    if (!user || !verifyPassword(currentPassword, user.passwordHash)) {
      throw new AppError({
        code: "AUTH_INVALID_CREDENTIALS",
        httpStatus: 401,
        layer: "service:auth",
        internalMessage: `Password change rejected due to invalid current password for user ${userId}`,
        publicMessage: "현재 비밀번호가 올바르지 않습니다",
      });
    }

    this.users.updatePasswordHash(userId, hashPassword(newPassword));
    this.sessions.deleteOtherSessionsForUser(userId, currentRawToken);
  }

  listUsers(): UserPublic[] {
    return this.users.list();
  }
}
