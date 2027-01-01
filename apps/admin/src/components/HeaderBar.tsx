import type { UserPublic } from "@opsgate/shared";

interface HeaderBarProps {
  user: UserPublic;
  busy: boolean;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onRefresh: () => void;
  onLogout: () => void;
}

export function HeaderBar({ user, busy, theme, onToggleTheme, onRefresh, onLogout }: HeaderBarProps) {
  return (
    <header className="header">
      <div>
        <h1>OpsGate</h1>
        <p>프로젝트별 스레드 분석 · 승인 원장 · 운영 콘솔</p>
      </div>
      <div className="row">
        <span className="muted">
          {user.name} ({user.email})
        </span>
        <span className={`badge role-${user.role}`}>{user.role}</span>
        <button className="btn" type="button" onClick={onToggleTheme}>
          {theme === "dark" ? "라이트 모드" : "다크 모드"}
        </button>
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
