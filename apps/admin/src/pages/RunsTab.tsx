import { useState, type FormEvent } from "react";
import type { ApprovalDecision, RunRecord } from "@opsgate/shared";
import { THREAD_PRESETS } from "../constants/presets";

interface RunsTabProps {
  currentUserId: string;
  runs: RunRecord[];
  canOperate: boolean;
  busy: boolean;
  onIngest: (title: string, threadText: string) => Promise<void>;
  onDecision: (run: RunRecord, decision: ApprovalDecision) => Promise<void>;
}

export function RunsTab({ currentUserId, runs, canOperate, busy, onIngest, onDecision }: RunsTabProps) {
  const [title, setTitle] = useState(THREAD_PRESETS[0].title);
  const [threadText, setThreadText] = useState(THREAD_PRESETS[0].thread);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    await onIngest(title, threadText);
  }

  return (
    <div className="grid-main">
      <section className="card">
        <h2 style={{ marginTop: 0, fontSize: 16 }}>채팅 스레드 실행 시뮬레이터</h2>
        {!canOperate ? (
          <p className="muted">현재 계정 권한(`viewer`)은 읽기 전용입니다. 실행·승인은 approver 이상 권한이 필요합니다.</p>
        ) : (
          <>
            <p className="muted" style={{ marginTop: 0 }}>
              Discord 키 없이도 CS·요청·보안 대화를 넣어 Triage → Analyst(단가표) → Visualizer → 승인 게이트를 바로
              시험할 수 있습니다.
            </p>
            <div className="row" style={{ marginBottom: 10 }}>
              {THREAD_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="btn"
                  onClick={() => {
                    setTitle(preset.title);
                    setThreadText(preset.thread);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <form onSubmit={(event) => void handleSubmit(event)}>
              <label className="muted">스레드 제목</label>
              <input
                className="input"
                style={{ marginBottom: 10, marginTop: 4 }}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                required
              />
              <label className="muted">대화 내용 (작성자: 내용)</label>
              <textarea
                className="textarea"
                style={{ marginBottom: 12, marginTop: 4 }}
                value={threadText}
                onChange={(event) => setThreadText(event.target.value)}
                required
              />
              <button className="btn primary" type="submit" disabled={busy} style={{ width: "100%" }}>
                {busy ? "에이전트 분석 중..." : "멀티 에이전트 파이프라인 실행"}
              </button>
            </form>
          </>
        )}
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0, fontSize: 16 }}>실행 히스토리 & 승인 원장 ({runs.length})</h2>
        {runs.length === 0 ? (
          <p className="muted">선택한 프로젝트에 아직 실행된 스레드가 없습니다.</p>
        ) : (
          runs.map((run) => (
            <article className="run-item" key={run.id}>
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
                <div className="row">
                  <strong>{run.title}</strong>
                  <span className="muted">({run.id})</span>
                </div>
                <div className="row">
                  {run.triage && <span className={`badge ${run.triage.riskLevel}`}>risk: {run.triage.riskLevel}</span>}
                  <span className={`badge ${run.status}`}>{run.status}</span>
                </div>
              </div>

              {run.analysis && (
                <div style={{ fontSize: 13 }}>
                  <p style={{ margin: "6px 0" }}>{run.analysis.background}</p>
                  <div className="row muted" style={{ marginBottom: 8 }}>
                    <span>타당성: {run.analysis.estimate.feasible}</span>
                    <span>·</span>
                    <span>
                      예상 공수: {run.analysis.estimate.effortHoursMin}~{run.analysis.estimate.effortHoursMax}시간
                    </span>
                    <span>·</span>
                    <span>
                      예상 월 비용: {run.analysis.estimate.monthlyCostKrwMin.toLocaleString()}~
                      {run.analysis.estimate.monthlyCostKrwMax.toLocaleString()}원
                    </span>
                    <span>·</span>
                    <span>해시: {run.payloadHash}</span>
                    {run.requestedBy && run.requestedBy === currentUserId && (
                      <>
                        <span>·</span>
                        <span className="badge">내 요청</span>
                      </>
                    )}
                  </div>

                  {run.publishTargets && (
                    <div className="row" style={{ marginBottom: 8 }}>
                      <span className="muted">확정 발행 대상:</span>
                      <span className="badge">
                        Notion: {run.publishTargets.notionDatabaseId ?? "Mock / 미설정"}
                      </span>
                      <span className="badge">
                        Jira: {run.publishTargets.jiraProjectKey ?? "Mock / 미설정"}
                      </span>
                    </div>
                  )}

                  {run.analysis.decisions.length > 0 && (
                    <div style={{ marginBottom: 8 }}>
                      <div className="muted" style={{ marginBottom: 4 }}>
                        결정 사항 ({run.analysis.decisions.length})
                      </div>
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {run.analysis.decisions.map((decision, idx) => (
                          <li key={idx}>{decision}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {run.analysis.actionItems.length > 0 && (
                    <div style={{ marginBottom: 8 }}>
                      <div className="muted" style={{ marginBottom: 4 }}>
                        발행 예정 액션 아이템 / Jira 티켓 ({run.analysis.actionItems.length})
                      </div>
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {run.analysis.actionItems.map((item, idx) => (
                          <li key={idx} style={{ marginBottom: 4 }}>
                            <strong>
                              [{item.priority} / {item.ownerRole}] {item.title}
                            </strong>
                            <div className="muted">{item.description}</div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {run.analysis.risks.length > 0 && (
                    <div style={{ marginBottom: 8 }}>
                      <div className="muted" style={{ marginBottom: 4 }}>
                        리스크 & 확인 필요 ({run.analysis.risks.length})
                      </div>
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {run.analysis.risks.map((risk, idx) => (
                          <li key={idx}>{risk}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {run.approval?.actor && (
                    <div className="row muted" style={{ marginBottom: 8 }}>
                      <span>처리자: {run.approval.actor}</span>
                      {run.approval.selfApproved === true && <span className="badge medium">자기 승인</span>}
                      {run.approval.reason && <span>· 사유: {run.approval.reason}</span>}
                    </div>
                  )}

                  <div className="muted" style={{ marginBottom: 6 }}>
                    마스킹된 입력 미리보기:
                  </div>
                  <div className="code-box" style={{ marginBottom: 8 }}>
                    {run.analysis.maskedInputPreview}
                  </div>

                  {run.analysis.visual.kind !== "none" && (
                    <div style={{ marginBottom: 10 }}>
                      <div className="muted" style={{ marginBottom: 4 }}>
                        자동 시각화 ({run.analysis.visual.kind}): {run.analysis.visual.reason}
                      </div>
                      {run.analysis.visual.previewUrl && (
                        <img
                          src={run.analysis.visual.previewUrl}
                          alt={run.analysis.visual.title}
                          style={{
                            maxWidth: "100%",
                            maxHeight: 240,
                            borderRadius: 8,
                            border: "1px solid var(--line)",
                          }}
                        />
                      )}
                    </div>
                  )}

                  {run.published && (
                    <div className="row" style={{ marginBottom: 8 }}>
                      {run.published.notionUrl && (
                        <span className="badge live">Notion: {run.published.notionUrl}</span>
                      )}
                      {run.published.jiraKeys.length > 0 && (
                        <span className="badge live">Jira: {run.published.jiraKeys.join(", ")}</span>
                      )}
                    </div>
                  )}
                </div>
              )}

              {canOperate && (run.status === "awaiting_approval" || run.status === "held") && (
                <div className="row" style={{ marginTop: 10 }}>
                  <button
                    className="btn primary"
                    disabled={busy}
                    onClick={() => void onDecision(run, "approved")}
                  >
                    승인 (Notion·Jira 등록)
                  </button>
                  {run.status === "awaiting_approval" && (
                    <button className="btn" disabled={busy} onClick={() => void onDecision(run, "held")}>
                      보류
                    </button>
                  )}
                  <button className="btn danger" disabled={busy} onClick={() => void onDecision(run, "rejected")}>
                    거부
                  </button>
                </div>
              )}
            </article>
          ))
        )}
      </section>
    </div>
  );
}
