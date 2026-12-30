import { useState, type FormEvent } from "react";

interface LoginPageProps {
  busy: boolean;
  error: string | null;
  onLogin: (email: string, password: string) => Promise<void>;
}

export function LoginPage({ busy, error, onLogin }: LoginPageProps) {
  const [email, setEmail] = useState("owner@opsgate.local");
  const [password, setPassword] = useState("");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    await onLogin(email, password);
    setPassword("");
  }

  return (
    <div className="page">
      <div className="card login-box">
        <h1 style={{ marginTop: 0, fontSize: 22 }}>OpsGate Admin 로그인</h1>
        <p className="muted" style={{ marginTop: 0 }}>
          최초 기동 시 1개의 최고 관리자(owner) 계정이 생성됩니다. 추가 계정은 로그인 후 어드민에서 권한과 함께
          발급합니다.
        </p>
        {error && (
          <div className="alert-error" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}
        <form onSubmit={(event) => void handleSubmit(event)}>
          <label className="muted">이메일</label>
          <input
            className="input"
            type="email"
            style={{ marginTop: 4, marginBottom: 10 }}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
          <label className="muted">비밀번호</label>
          <input
            className="input"
            type="password"
            style={{ marginTop: 4, marginBottom: 14 }}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder=".env의 OPSGATE_BOOTSTRAP_PASSWORD"
            required
          />
          <button className="btn primary" type="submit" disabled={busy} style={{ width: "100%" }}>
            {busy ? "로그인 중..." : "로그인"}
          </button>
        </form>
      </div>
    </div>
  );
}
