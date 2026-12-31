import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { UserPublic, UserRole } from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import { SqliteClientService } from "../sqlite-client.service.js";
import type { CountRow, UserRow } from "../types/database-rows.types.js";

export interface UserWithSecret extends UserPublic {
  passwordHash: string;
}

export interface CreateUserRecordInput {
  email: string;
  name: string;
  role: UserRole;
  passwordHash: string;
}

@Injectable()
export class UsersRepository {
  constructor(@Inject(SqliteClientService) private readonly sqlite: SqliteClientService) {}

  count(): number {
    const row = this.sqlite.db.prepare("SELECT COUNT(*) as cnt FROM users").get() as unknown as CountRow;
    return Number(row.cnt);
  }

  findByEmail(email: string): UserWithSecret | null {
    const row = this.sqlite.db
      .prepare("SELECT * FROM users WHERE lower(email) = lower(?)")
      .get(email) as UserRow | undefined;

    return row ? this.mapWithSecret(row) : null;
  }

  findById(id: string): UserPublic | null {
    const row = this.sqlite.db
      .prepare("SELECT * FROM users WHERE id = ?")
      .get(id) as UserRow | undefined;

    return row ? this.mapPublic(row) : null;
  }

  findByDiscordUserId(discordUserId: string): UserPublic | null {
    const normalized = discordUserId.trim();
    if (!normalized) {
      return null;
    }

    const row = this.sqlite.db
      .prepare("SELECT * FROM users WHERE discord_user_id = ?")
      .get(normalized) as UserRow | undefined;

    return row ? this.mapPublic(row) : null;
  }

  updateDiscordUserId(userId: string, discordUserId: string | null): UserPublic {
    const target = this.findById(userId);

    if (!target) {
      throw new AppError({
        code: "USER_NOT_FOUND",
        httpStatus: 404,
        layer: "db:users",
        internalMessage: `User not found for discord link update: ${userId}`,
      });
    }

    const normalized = discordUserId?.trim() || null;

    if (normalized) {
      const existing = this.findByDiscordUserId(normalized);
      if (existing && existing.id !== userId) {
        throw new AppError({
          code: "DISCORD_ID_ALREADY_LINKED",
          httpStatus: 409,
          layer: "db:users",
          internalMessage: `Discord user ID ${normalized} is already linked to user ${existing.id}`,
          publicMessage: "해당 Discord 사용자 ID는 이미 다른 계정에 연결되어 있습니다",
        });
      }
    }

    this.sqlite.db
      .prepare("UPDATE users SET discord_user_id = ? WHERE id = ?")
      .run(normalized, userId);

    return this.findById(userId)!;
  }

  list(): UserPublic[] {
    const rows = this.sqlite.db
      .prepare("SELECT * FROM users ORDER BY created_at ASC")
      .all() as unknown as UserRow[];

    return rows.map((row) => this.mapPublic(row));
  }

  create(input: CreateUserRecordInput): UserPublic {
    const existing = this.findByEmail(input.email);

    if (existing) {
      throw new AppError({
        code: "USER_EMAIL_DUPLICATE",
        httpStatus: 409,
        layer: "db:users",
        internalMessage: `Duplicate email registration attempt: ${maskSensitiveData(input.email)}`,
        publicMessage: "이미 등록된 이메일입니다",
      });
    }

    const id = `usr_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    this.sqlite.db
      .prepare(
        `INSERT INTO users (id, email, name, role, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.email.trim().toLowerCase(), input.name.trim(), input.role, input.passwordHash, now);

    return this.findById(id)!;
  }

  updateRole(userId: string, role: UserRole): UserPublic {
    const target = this.findById(userId);

    if (!target) {
      throw new AppError({
        code: "USER_NOT_FOUND",
        httpStatus: 404,
        layer: "db:users",
        internalMessage: `User not found for role update: ${userId}`,
      });
    }

    if (target.role === "owner" && role !== "owner") {
      const owners = this.sqlite.db
        .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'owner'")
        .get() as unknown as CountRow;

      if (Number(owners.cnt) <= 1) {
        throw new AppError({
          code: "LAST_OWNER_PROTECTED",
          httpStatus: 409,
          layer: "db:users",
          internalMessage: "Attempted to demote the last remaining owner",
          publicMessage: "마지막 최고 관리자(owner)의 권한은 해제할 수 없습니다",
        });
      }
    }

    this.sqlite.db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, userId);

    return this.findById(userId)!;
  }

  findWithSecretById(id: string): UserWithSecret | null {
    const row = this.sqlite.db
      .prepare("SELECT * FROM users WHERE id = ?")
      .get(id) as UserRow | undefined;

    return row ? this.mapWithSecret(row) : null;
  }

  listOwnersWithSecret(): UserWithSecret[] {
    const rows = this.sqlite.db
      .prepare("SELECT * FROM users WHERE role = 'owner'")
      .all() as unknown as UserRow[];

    return rows.map((row) => this.mapWithSecret(row));
  }

  updatePasswordHash(userId: string, passwordHash: string): void {
    const result = this.sqlite.db
      .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
      .run(passwordHash, userId);

    if (result.changes === 0) {
      throw new AppError({
        code: "USER_NOT_FOUND",
        httpStatus: 404,
        layer: "db:users",
        internalMessage: `User not found for password update: ${userId}`,
      });
    }
  }

  deleteById(userId: string, actorUserId: string): UserPublic {
    if (userId === actorUserId) {
      throw new AppError({
        code: "SELF_DELETE_FORBIDDEN",
        httpStatus: 409,
        layer: "db:users",
        internalMessage: `User ${actorUserId} attempted to delete their own account`,
        publicMessage: "현재 로그인한 본인 계정은 삭제할 수 없습니다",
      });
    }

    const target = this.findById(userId);

    if (!target) {
      throw new AppError({
        code: "USER_NOT_FOUND",
        httpStatus: 404,
        layer: "db:users",
        internalMessage: `User not found for deletion: ${userId}`,
      });
    }

    if (target.role === "owner") {
      const owners = this.sqlite.db
        .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'owner'")
        .get() as unknown as CountRow;

      if (Number(owners.cnt) <= 1) {
        throw new AppError({
          code: "LAST_OWNER_PROTECTED",
          httpStatus: 409,
          layer: "db:users",
          internalMessage: "Attempted to delete the last remaining owner",
          publicMessage: "마지막 최고 관리자(owner) 계정은 삭제할 수 없습니다",
        });
      }
    }

    this.sqlite.db.prepare("DELETE FROM users WHERE id = ?").run(userId);

    return target;
  }

  mapPublic(row: UserRow): UserPublic {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role as UserRole,
      discordUserId: row.discord_user_id ?? null,
      createdAt: row.created_at,
    };
  }

  private mapWithSecret(row: UserRow): UserWithSecret {
    return {
      ...this.mapPublic(row),
      passwordHash: row.password_hash,
    };
  }
}
