import { useState, type FormEvent } from "react";
import type { CreateGuardrailInput, EventCategory, GuardrailRecord } from "@opsgate/shared";

const GUARDRAIL_ACTIVE_CAP_PER_PROJECT = 20;

interface GuardrailsTabProps {
  projectId: string;
  projectSlug: string;
  guardrails: GuardrailRecord[];
  canDraft: boolean;
  isOwner: boolean;
  busy: boolean;
  onCreateDraft: (input: CreateGuardrailInput) => Promise<boolean>;
  onActivate: (id: string) => Promise<void>;
  onRetire: (id: string, reason: string) => Promise<void>;
  onSupersede: (id: string, ruleText: string) => Promise<void>;
  onExportMarkdown: (includeSecurity: boolean) => Promise<void>;
  onCopyMarkdown: (includeSecurity: boolean) => Promise<boolean>;
}

const CATEGORIES: Array<{ value: EventCategory; label: string }> = [
  { value: "incident", label: "incident (장애 대응)" },
  { value: "security", label: "security (보안 — 공개 내보내기 기본 제외)" },
  { value: "feature_request", label: "feature_request (기능 개발)" },
  { value: "cs_analysis", label: "cs_analysis (CS 분석)" },
  { value: "general", label: "general (일반)" },
];

export function GuardrailsTab({
  projectId,
  projectSlug,
  guardrails,
  canDraft,
  isOwner,
  busy,
  onCreateDraft,
  onActivate,
  onRetire,
  onSupersede,
  onExportMarkdown,
  onCopyMarkdown,
}: GuardrailsTabProps) {
  const [category, setCategory] = useState<EventCategory>("incident");
  const [ruleText, setRuleText] = useState("");
  const [reviewDays, setReviewDays] = useState(90);
  const [includeSecurityOnExport, setIncludeSecurityOnExport] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState(false);

  const activeNonExpiredCount = guardrails.filter((g) => g.status === "active" && !g.isExpired).length;

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    const ok = await onCreateDraft({
      projectId,
      category,
      ruleText: ruleText.trim(),
      reviewDays,
    });
    if (ok) {
      setRuleText("");
    }
  }

  return (
    <div className="grid-main">
      <section className="card">
        <h2 style={{ marginTop: 0, fontSize: 16 }}>재발 방지 규칙 초안 등록</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          확정된 규칙(프로젝트당 최대 {GUARDRAIL_ACTIVE_CAP_PER_PROJECT}개, 분석 시 최대 5개 자동 주입)은 다음 장애·이슈 분석 AI에 참고 자료로 전달되고, 코딩 AI용{" "}
          <code>OPS_GUARDRAILS.md</code>로 내보낼 수 있습니다.
        </p>

        {!canDraft ? (
          <p className="muted">
            재발 방지 규칙 작성·내보내기는 <strong>developer</strong> 또는 <strong>owner</strong> 권한이 필요합니다.
          </p>
        ) : (
          <>
            <form onSubmit={(event) => void handleCreate(event)}>
              <label className="muted">카테고리</label>
              <select
                className="input"
                style={{ marginTop: 4, marginBottom: 10 }}
                value={category}
                onChange={(event) => setCategory(event.target.value as EventCategory)}
              >
                {CATEGORIES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>

              <label className="muted">규칙 문구 (200자 이하 한 줄 · URL/코드블록/셸 명령 금지)</label>
              <input
                className="input"
                style={{ marginTop: 4, marginBottom: 10 }}
                maxLength={200}
                placeholder="예: 결제 외부 웹훅 호출은 최소 10초 타임아웃과 멱등성 키를 필수로 지정한다."
                value={ruleText}
                onChange={(event) => setRuleText(event.target.value)}
                required
              />

              <label className="muted">재검토 주기 (일, 기본 90일)</label>
              <input
                className="input"
                type="number"
                min={1}
                max={365}
                style={{ marginTop: 4, marginBottom: 12 }}
                value={reviewDays}
                onChange={(event) => setReviewDays(Number(event.target.value) || 90)}
              />

              <button className="btn primary" type="submit" disabled={busy} style={{ width: "100%" }}>
                초안(draft) 등록
              </button>
            </form>

            <hr style={{ border: 0, borderTop: "1px solid var(--line)", margin: "18px 0" }} />

            <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>코딩 AI용 마크다운 동기화 / 내보내기</h3>
            <p className="muted" style={{ marginTop: 0, fontSize: 12 }}>
              규칙을 확정·폐기할 때마다 로컬 <code>.gitignore</code> 경로(<code>data/guardrails/{projectSlug}.md</code>)에
              항상 <strong>1개 파일로 자동 덮어쓰기</strong>됩니다.
            </p>
            <label className="row muted" style={{ marginBottom: 10, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={includeSecurityOnExport}
                onChange={(event) => setIncludeSecurityOnExport(event.target.checked)}
              />
              <span>security 카테고리 규칙도 포함 (공개 저장소 커밋 시 비권장)</span>
            </label>
            <div className="row" style={{ gap: 8 }}>
              <button
                className="btn primary"
                type="button"
                disabled={busy}
                style={{ flex: 1 }}
                onClick={() => {
                  setCopiedNotice(false);
                  void onCopyMarkdown(includeSecurityOnExport).then((ok) => {
                    if (ok) {
                      setCopiedNotice(true);
                      setTimeout(() => setCopiedNotice(false), 2500);
                    }
                  });
                }}
              >
                {copiedNotice ? "클립보드 복사됨!" : "마크다운 복사"}
              </button>
              <button
                className="btn"
                type="button"
                disabled={busy}
                style={{ flex: 1 }}
                onClick={() => void onExportMarkdown(includeSecurityOnExport)}
              >
                파일 저장·덮어쓰기 ({activeNonExpiredCount}건)
              </button>
            </div>
          </>
        )}
      </section>

      <section className="card">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 10 }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>
            프로젝트 재발 방지 규칙 ({activeNonExpiredCount} / {GUARDRAIL_ACTIVE_CAP_PER_PROJECT} 활성)
          </h2>
          <span className="muted" style={{ fontSize: 12 }}>
            전체 {guardrails.length}건
          </span>
        </div>

        {guardrails.length === 0 ? (
          <p className="muted">
            아직 등록된 재발 방지 규칙이 없습니다. 실행 탭에서 완료된 장애의 <strong>해결 기록</strong>을 남기거나 왼쪽에서 초안을 등록해 보세요.
          </p>
        ) : (
          guardrails.map((rule) => (
            <article className="run-item" key={rule.id}>
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                <div className="row">
                  <span className={`badge ${rule.status === "active" && !rule.isExpired ? "live" : ""}`}>
                    {rule.status}
                    {rule.status === "active" && rule.isExpired ? " (만료)" : ""}
                  </span>
                  <span className="badge">{rule.category}</span>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {rule.id}
                  </span>
                </div>
                <span className="muted" style={{ fontSize: 12 }}>
                  재검토 기한: {rule.reviewAt.slice(0, 10)}
                </span>
              </div>

              <p style={{ margin: "6px 0", fontSize: 14, fontWeight: 500 }}>{rule.ruleText}</p>

              {rule.policyWarning && (
                <div className="alert-error" style={{ margin: "8px 0", padding: "8px 10px", fontSize: 12 }}>
                  ⚠️ {rule.policyWarning}
                </div>
              )}

              <div className="row muted" style={{ fontSize: 12, marginBottom: 8 }}>
                {rule.sourceRunId && <span>근거 Run: {rule.sourceRunId}</span>}
                {rule.supersedesId && <span>· 대체 대상: {rule.supersedesId}</span>}
                {rule.retiredReason && <span>· 폐기 사유: {rule.retiredReason}</span>}
              </div>

              <div className="row">
                {isOwner && rule.status === "draft" && (
                  <button className="btn primary" type="button" disabled={busy} onClick={() => void onActivate(rule.id)}>
                    확정 (AI 적용 활성화)
                  </button>
                )}
                {canDraft && rule.status === "active" && (
                  <button
                    className="btn"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const nextText = window.prompt("기존 규칙을 대체할 새 초안 문구 (200자 이하):", rule.ruleText);
                      if (nextText && nextText.trim()) {
                        void onSupersede(rule.id, nextText.trim());
                      }
                    }}
                  >
                    대체 초안 작성
                  </button>
                )}
                {isOwner && rule.status !== "retired" && (
                  <button
                    className="btn danger"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const reason = window.prompt("규칙 폐기 사유를 입력해 주세요:");
                      if (reason && reason.trim()) {
                        void onRetire(rule.id, reason.trim());
                      }
                    }}
                  >
                    폐기
                  </button>
                )}
              </div>
            </article>
          ))
        )}
      </section>
    </div>
  );
}
