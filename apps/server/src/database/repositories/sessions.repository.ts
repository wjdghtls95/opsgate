import { randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { UserPublic, UserRole } from "@opsgate/shared";
import { SESSION_TTL_MS } from "../../common/constants/auth.constants.js";
import { sha256Hex } from "../../common/utils/crypto.util.js";
import { SqliteClientService } from "../sqlite-client.service.js";
import type { UserRow } from "../types/database-rows.types.js";

export interface CreatedSession {
  rawToken: string;
  expiresAt: string;
}

@Injectable()
export class SessionsRepository {
  constructor(@Inject(SqliteClientService) private readonly sqlite: SqliteClientService) {}

  create(userId: string, ttlMs: number = SESSION_TTL_MS): CreatedSession {
    const rawToken = randomBytes(32).toString("hex");
    const tokenHash = sha256Hex(rawToken);
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    this.sqlite.db
      .prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
      .run(tokenHash, userId, expiresAt, now);

    return { rawToken, expiresAt };
  }

  findUserByToken(rawToken: string): UserPublic | null {
    const tokenHash = sha256Hex(rawToken);
    const now = new Date().toISOString();

    const row = this.sqlite.db
      .prepare(
        `SELECT u.* FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(tokenHash, now) as UserRow | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role as UserRole,
      discordUserId: row.discord_user_id ?? null,
      createdAt: row.created_at,
    };
  }

  deleteByToken(rawToken: string): void {
    this.sqlite.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256Hex(rawToken));
  }

  deleteOtherSessionsForUser(userId: string, keepRawToken?: string): void {
    if (keepRawToken) {
      this.sqlite.db
        .prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?")
        .run(userId, sha256Hex(keepRawToken));
      return;
    }

    this.sqlite.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  }
}
