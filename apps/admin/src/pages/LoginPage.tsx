import { useState, type FormEvent } from "react";
import type { InitialSetupInput } from "@opsgate/shared";

interface LoginPageProps {
  busy: boolean;
  error: string | null;
  needsSetup: boolean;
  requiresSetupCode: boolean;
  onLogin: (email: string, password: string) => Promise<void>;
  onCompleteSetup: (input: InitialSetupInput) => Promise<void>;
}

export function LoginPage({
  busy,
  error,
  needsSetup,
  requiresSetupCode,
  onLogin,
  onCompleteSetup,
}: LoginPageProps) {
  const [email, setEmail] = useState("owner@opsgate.local");
  const [name, setName] = useState("Owner");
  const [password, setPassword] = useState("");
  const [setupCode, setSetupCode] = useState("");

  async function handleLoginSubmit(event: FormEvent) {
    event.preventDefault();
    await onLogin(email, password);
    setPassword("");
  }

  async function handleSetupSubmit(event: FormEvent) {
    event.preventDefault();
    await onCompleteSetup({
      email,
      name: name.trim() || "Owner",
      password,
      setupCode: requiresSetupCode ? setupCode.trim() : undefined,
    });
    setPassword("");
    setSetupCode("");
  }

  if (needsSetup) {
    return (
      <div className="page">
        <div className="card login-box">
          <h1 style={{ marginTop: 0, fontSize: 22 }}>OpsGate 최초 최고 관리자 설정</h1>
          <p className="muted" style={{ marginTop: 0 }}>
            DB에 아직 계정이 없습니다. 첫 최고 관리자(owner) 계정을 1회 생성하면 이 설정 화면은 영구적으로 닫힙니다.
          </p>
          {error && (
            <div className="alert-error" style={{ marginBottom: 12 }}>
              {error}
            </div>
          )}
          <form onSubmit={(event) => void handleSetupSubmit(event)}>
            <label className="muted">관리자 이메일</label>
            <input
              className="input"
              type="email"
              style={{ marginTop: 4, marginBottom: 10 }}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
            <label className="muted">표시 이름</label>
            <input
              className="input"
              type="text"
              style={{ marginTop: 4, marginBottom: 10 }}
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
            <label className="muted">비밀번호 (최소 10자)</label>
            <input
              className="input"
              type="password"
              minLength={10}
              style={{ marginTop: 4, marginBottom: 10 }}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="10자 이상 강력한 비밀번호 입력"
              required
            />
            {requiresSetupCode && (
              <>
                <label className="muted">서버 콘솔 1회용 Setup 코드</label>
                <input
                  className="input"
                  type="text"
                  style={{ marginTop: 4, marginBottom: 14 }}
                  value={setupCode}
                  onChange={(event) => setSetupCode(event.target.value)}
                  placeholder="서버 로그에 출력된 32자리 Setup 코드"
                  required
                />
              </>
            )}
            <button className="btn primary" type="submit" disabled={busy} style={{ width: "100%" }}>
              {busy ? "초기 관리자 생성 중..." : "최초 관리자(owner) 생성 및 로그인"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="card login-box">
        <h1 style={{ marginTop: 0, fontSize: 22 }}>OpsGate Admin 로그인</h1>
        <p className="muted" style={{ marginTop: 0 }}>
          최고 관리자(owner) 계정으로 로그인하세요. 추가 계정은 로그인 후 어드민에서 권한과 함께 발급합니다.
        </p>
        {error && (
          <div className="alert-error" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}
        <form onSubmit={(event) => void handleLoginSubmit(event)}>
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
            placeholder="비밀번호 입력"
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
