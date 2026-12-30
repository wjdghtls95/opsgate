import type { UserPublic } from "@opsgate/shared";

interface HeaderBarProps {
  user: UserPublic;
  busy: boolean;
  onRefresh: () => void;
  onLogout: () => void;
}

export function HeaderBar({ user, busy, onRefresh, onLogout }: HeaderBarProps) {
  return (
    <header className="header">
      <div>
        <h1>OpsGate Admin</h1>
        <p>멀티 프로젝트 · 멀티 에이전트 협업·승인 원장·에러 진단 콘솔 (v0.1)</p>
      </div>
      <div className="row">
        <span className="muted">
          {user.name} ({user.email})
        </span>
        <span className={`badge role-${user.role}`}>{user.role}</span>
        <button className="btn" onClick={onRefresh} disabled={busy}>
          새로고침
        </button>
        <button className="btn" onClick={onLogout} disabled={busy}>
          로그아웃
        </button>
      </div>
    </header>
  );
}
