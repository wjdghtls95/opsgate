import { randomBytes, timingSafeEqual } from "node:crypto";
import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import type { CreateUserInput, InitialSetupInput, UserPublic, UserRole } from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { RateLimitService } from "../../common/services/rate-limit.service.js";
import { hashPassword, verifyPassword } from "../../common/utils/password.util.js";
import { ConfigService } from "../../config/config.service.js";
import { SessionsRepository } from "../../database/repositories/sessions.repository.js";
import { UsersRepository } from "../../database/repositories/users.repository.js";

const FORBIDDEN_DEFAULT_PASSWORDS = new Set(["change-me-strong-password-123!", "password", "admin1234567"]);

function isLoopbackIp(clientIp?: string): boolean {
  const normalized = (clientIp ?? "").trim().toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "::ffff:127.0.0.1" ||
    normalized === "localhost"
  );
}

export interface LoginSessionResult {
  user: UserPublic;
  rawToken: string;
  expiresAt: string;
}

export interface SetupStatusResult {
  needsSetup: boolean;
  requiresSetupCode: boolean;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private oneTimeSetupCode: string | null = null;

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
   * Initializes the first `owner` only when the users table is empty:
   * - If users already exist in production, verifies no legacy owner still uses a public default password.
   * - If `OPSGATE_BOOTSTRAP_PASSWORD` is explicitly provided, validates strength in production and seeds once.
   * - Otherwise enters First-Run Web Setup Mode with an in-memory one-time setup code.
   */
  ensureBootstrapOwner(): UserPublic | null {
    if (this.users.count() > 0) {
      this.oneTimeSetupCode = null;

      // Legacy v0.1.0 safeguard: runs once at production boot only (0ms per request).
      // Once all deployed DBs have rotated off the initial commit's default password, this block can be safely removed.
      if (this.config.value.nodeEnv === "production") {
        this.assertNoLegacyDefaultOwnerPassword();
      }

      return null;
    }

    const bootstrapPassword = this.config.value.bootstrapPassword;

    if (bootstrapPassword) {
      if (this.config.value.nodeEnv === "production") {
        if (bootstrapPassword.length < 10 || FORBIDDEN_DEFAULT_PASSWORDS.has(bootstrapPassword)) {
          throw new Error(
            "FATAL: Refusing to boot in production with a weak or default OPSGATE_BOOTSTRAP_PASSWORD. " +
              "Leave OPSGATE_BOOTSTRAP_PASSWORD empty to use First-Run Web Setup, or provide a strong >=10 char password.",
          );
        }
      }

      this.oneTimeSetupCode = null;
      return this.users.create({
        email: this.config.value.bootstrapEmail ?? "owner@opsgate.local",
        name: "Bootstrap Owner",
        role: "owner",
        passwordHash: hashPassword(bootstrapPassword),
      });
    }

    this.oneTimeSetupCode = randomBytes(16).toString("hex");
    if (this.config.value.nodeEnv === "production") {
      this.logger.warn(
        `[First-Run Setup] DB에 계정이 없습니다. 웹 어드민 최초 설정 화면에서 아래 1회용 Setup 코드를 입력하세요 (첫 owner 생성 즉시 폐기): ${this.oneTimeSetupCode}`,
      );
    } else if (this.config.value.nodeEnv !== "test") {
      this.logger.log(
        `[First-Run Setup] 로컬(127.0.0.1)에서는 바로 최초 owner 생성이 가능하며, 원격 IP에서는 아래 1회용 Setup 코드가 필요합니다: ${this.oneTimeSetupCode}`,
      );
    }

    return null;
  }

  getSetupStatus(clientIp?: string, hasForwardedHeader = false): SetupStatusResult {
    const needsSetup = this.users.count() === 0;
    const isDirectLoopback = !hasForwardedHeader && isLoopbackIp(clientIp);
    const requiresSetupCode = needsSetup && (this.config.value.nodeEnv === "production" || !isDirectLoopback);
    return {
      needsSetup,
      requiresSetupCode,
    };
  }

  /**
   * Internal in-process accessor used only by automated tests (never exposed via HTTP).
   */
  getPendingSetupCode(): string | null {
    return this.oneTimeSetupCode;
  }

  completeInitialSetup(
    input: InitialSetupInput,
    clientIp: string,
    hasForwardedHeader = false,
  ): LoginSessionResult {
    if (this.users.count() > 0) {
      throw new AppError({
        code: "SETUP_ALREADY_COMPLETED",
        httpStatus: 409,
        layer: "service:auth",
        internalMessage: "Initial owner setup attempted after users already exist",
        publicMessage: "이미 초기 최고 관리자 설정이 완료되었습니다",
      });
    }

    this.assertAllowedPassword(input.password);

    const isDirectLoopback = !hasForwardedHeader && isLoopbackIp(clientIp);
    const requiresSetupCode = this.config.value.nodeEnv === "production" || !isDirectLoopback;

    if (requiresSetupCode) {
      const limitKey = `setup:${clientIp}`;
      const check = this.rateLimit.check(limitKey);

      if (!check.allowed) {
        throw new AppError({
          code: "SETUP_RATE_LIMITED",
          httpStatus: 429,
          layer: "service:auth",
          internalMessage: `Setup code brute-force lock triggered for ${clientIp}`,
          publicMessage: `설정 코드 시도가 너무 많습니다. ${check.retryAfterSec}초 후 다시 시도하세요`,
        });
      }

      const providedBuf = Buffer.from(input.setupCode?.trim() ?? "", "utf8");
      const expectedBuf = Buffer.from(this.oneTimeSetupCode ?? "", "utf8");
      const isMatch =
        expectedBuf.length > 0 &&
        providedBuf.length === expectedBuf.length &&
        timingSafeEqual(providedBuf, expectedBuf);

      if (!isMatch) {
        this.rateLimit.recordFailure(limitKey);
        throw new AppError({
          code: "INVALID_SETUP_CODE",
          httpStatus: 403,
          layer: "service:auth",
          internalMessage: "Invalid or missing one-time setup code during first-run setup",
          publicMessage: "서버 콘솔에 출력된 1회용 Setup 코드가 일치하지 않습니다",
        });
      }

      this.rateLimit.reset(limitKey);
    }

    const created = this.users.create({
      email: input.email,
      name: input.name,
      role: "owner",
      passwordHash: hashPassword(input.password),
    });

    this.oneTimeSetupCode = null;
    const session = this.sessions.create(created.id);

    return {
      user: created,
      rawToken: session.rawToken,
      expiresAt: session.expiresAt,
    };
  }

  private assertAllowedPassword(password: string): void {
    if (FORBIDDEN_DEFAULT_PASSWORDS.has(password.trim())) {
      throw new AppError({
        code: "PASSWORD_FORBIDDEN_DEFAULT",
        httpStatus: 400,
        layer: "service:auth",
        internalMessage: "Rejected attempt to set a publicly known default password",
        publicMessage: "공개된 기본·예시 비밀번호는 사용할 수 없습니다. 다른 비밀번호를 입력해 주세요",
      });
    }
  }

  private assertNoLegacyDefaultOwnerPassword(): void {
    const owners = this.users.listOwnersWithSecret();

    for (const owner of owners) {
      for (const forbidden of FORBIDDEN_DEFAULT_PASSWORDS) {
        if (verifyPassword(forbidden, owner.passwordHash)) {
          throw new Error(
            "FATAL: Refusing to boot in production because an existing owner account still uses a public default password. " +
              "Start once locally with NODE_ENV=development, rotate the owner password via Admin (PATCH /api/auth/password), " +
              "then restart with NODE_ENV=production.",
          );
        }
      }
    }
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
        discordUserId: user.discordUserId,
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
    this.assertAllowedPassword(input.password);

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

  updateManagedUserDiscordId(userId: string, discordUserId: string | null): UserPublic {
    return this.users.updateDiscordUserId(userId, discordUserId);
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

    this.assertAllowedPassword(newPassword);

    this.users.updatePasswordHash(userId, hashPassword(newPassword));
    this.sessions.deleteOtherSessionsForUser(userId, currentRawToken);
  }

  listUsers(): UserPublic[] {
    return this.users.list();
  }
}
