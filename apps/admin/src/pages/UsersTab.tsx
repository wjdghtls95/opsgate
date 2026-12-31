import { useState, type FormEvent } from "react";
import type { CreateUserInput, UserPublic, UserRole } from "@opsgate/shared";

interface UsersTabProps {
  currentUserId: string;
  users: UserPublic[];
  busy: boolean;
  onCreateUser: (input: CreateUserInput) => Promise<boolean>;
  onChangeRole: (userId: string, role: UserRole) => Promise<void>;
  onUpdateDiscordId: (userId: string, discordUserId: string | null) => Promise<void>;
  onDeleteUser: (user: UserPublic) => Promise<void>;
  onChangeOwnPassword: (currentPassword: string, newPassword: string) => Promise<boolean>;
}

export function UsersTab({
  currentUserId,
  users,
  busy,
  onCreateUser,
  onChangeRole,
  onUpdateDiscordId,
  onDeleteUser,
  onChangeOwnPassword,
}: UsersTabProps) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole>("approver");
  const [discordDrafts, setDiscordDrafts] = useState<Record<string, string>>({});

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordNotice, setPasswordNotice] = useState<string | null>(null);

  async function handleCreateSubmit(event: FormEvent) {
    event.preventDefault();

    const created = await onCreateUser({
      email: email.trim(),
      name: name.trim(),
      password,
      role,
    });

    if (created) {
      setEmail("");
      setName("");
      setPassword("");
    }
  }

  async function handlePasswordSubmit(event: FormEvent) {
    event.preventDefault();
    setPasswordNotice(null);

    const changed = await onChangeOwnPassword(currentPassword, newPassword);

    if (changed) {
      setCurrentPassword("");
      setNewPassword("");
      setPasswordNotice("비밀번호가 변경되었고 다른 기기의 기존 세션이 모두 만료되었습니다.");
    }
  }

  return (
    <div className="grid-main">
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <section className="card">
          <h2 style={{ marginTop: 0, fontSize: 16 }}>새 계정 발급 (owner 전용)</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            비밀번호는 Node scrypt(랜덤 솔트)로 해시 저장되며 최소 10자 이상이어야 합니다.
          </p>
          <form onSubmit={(event) => void handleCreateSubmit(event)}>
            <label className="muted">이메일</label>
            <input
              className="input"
              type="email"
              style={{ marginTop: 4, marginBottom: 10 }}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
            <label className="muted">이름</label>
            <input
              className="input"
              style={{ marginTop: 4, marginBottom: 10 }}
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
            <label className="muted">초기 비밀번호 (10자 이상)</label>
            <input
              className="input"
              type="password"
              minLength={10}
              style={{ marginTop: 4, marginBottom: 10 }}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
            <label className="muted">권한 (RBAC)</label>
            <select
              className="input"
              style={{ marginTop: 4, marginBottom: 14 }}
              value={role}
              onChange={(event) => setRole(event.target.value as UserRole)}
            >
              <option value="owner">owner (모든 권한 + 규칙 확정·계정·프로젝트 생성)</option>
              <option value="approver">approver (실행·승인·에러 진단·Outbox 재시도)</option>
              <option value="developer">developer (조회·해결 기록·재발 방지 초안·내보내기, 승인 불가)</option>
              <option value="viewer">viewer (읽기 전용)</option>
            </select>
            <button className="btn primary" type="submit" disabled={busy} style={{ width: "100%" }}>
              계정 생성
            </button>
          </form>
        </section>

        <section className="card">
          <h2 style={{ marginTop: 0, fontSize: 16 }}>내 비밀번호 변경 (owner 전용)</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            변경 즉시 다른 기기의 기존 세션이 모두 만료됩니다. (최소 10자 이상)
          </p>
          {passwordNotice && (
            <div className="badge live" style={{ display: "block", marginBottom: 10, padding: "8px 10px" }}>
              {passwordNotice}
            </div>
          )}
          <form onSubmit={(event) => void handlePasswordSubmit(event)}>
            <label className="muted">현재 비밀번호</label>
            <input
              className="input"
              type="password"
              style={{ marginTop: 4, marginBottom: 10 }}
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              required
            />
            <label className="muted">새 비밀번호 (10자 이상)</label>
            <input
              className="input"
              type="password"
              minLength={10}
              style={{ marginTop: 4, marginBottom: 14 }}
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              required
            />
            <button className="btn primary" type="submit" disabled={busy} style={{ width: "100%" }}>
              비밀번호 변경
            </button>
          </form>
        </section>
      </div>

      <section className="card">
        <h2 style={{ marginTop: 0, fontSize: 16 }}>등록된 계정 목록 ({users.length})</h2>
        <table>
          <thead>
            <tr>
              <th>이름</th>
              <th>이메일</th>
              <th>권한</th>
              <th>Discord ID 연결</th>
              <th>권한 변경</th>
              <th>삭제</th>
            </tr>
          </thead>
          <tbody>
            {users.map((entry) => {
              const isSelf = entry.id === currentUserId;
              const draftValue = discordDrafts[entry.id] ?? entry.discordUserId ?? "";

              return (
                <tr key={entry.id}>
                  <td>
                    {entry.name} {isSelf && <span className="muted">(나)</span>}
                  </td>
                  <td className="muted">{entry.email}</td>
                  <td>
                    <span className={`badge role-${entry.role}`}>{entry.role}</span>
                  </td>
                  <td>
                    <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                      <input
                        className="input"
                        style={{ width: 170, padding: "4px 8px", fontSize: 12 }}
                        placeholder="17~20자리 숫자"
                        value={draftValue}
                        disabled={busy}
                        onChange={(event) =>
                          setDiscordDrafts((prev) => ({ ...prev, [entry.id]: event.target.value }))
                        }
                      />
                      <button
                        className="btn"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const trimmed = draftValue.trim();
                          void onUpdateDiscordId(entry.id, trimmed ? trimmed : null);
                        }}
                      >
                        저장
                      </button>
                    </div>
                  </td>
                  <td>
                    <select
                      className="input"
                      style={{ width: "auto" }}
                      value={entry.role}
                      disabled={busy}
                      onChange={(event) => void onChangeRole(entry.id, event.target.value as UserRole)}
                    >
                      <option value="owner">owner</option>
                      <option value="approver">approver</option>
                      <option value="developer">developer</option>
                      <option value="viewer">viewer</option>
                    </select>
                  </td>
                  <td>
                    <button
                      className="btn danger"
                      type="button"
                      disabled={busy || isSelf}
                      title={isSelf ? "본인 계정은 삭제할 수 없습니다" : "계정 삭제"}
                      onClick={() => void onDeleteUser(entry)}
                    >
                      삭제
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}
