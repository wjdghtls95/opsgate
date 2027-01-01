import { useState, type FormEvent } from "react";
import type {
  ApprovalDecision,
  CreateResolutionInput,
  RecordPublishCheckpointInput,
  RunRecord,
} from "@opsgate/shared";
import { THREAD_PRESETS } from "../constants/presets";

interface RunsTabProps {
  currentUserId: string;
  runs: RunRecord[];
  canOperate: boolean;
  canRecordResolution: boolean;
  busy: boolean;
  onIngest: (title: string, threadText: string) => Promise<boolean>;
  onDecision: (run: RunRecord, decision: ApprovalDecision) => Promise<void>;
  onRecordPublishCheckpoint: (runId: string, input: RecordPublishCheckpointInput) => Promise<boolean>;
  onRecordResolution: (runId: string, input: CreateResolutionInput) => Promise<boolean>;
}

export function RunsTab({
  currentUserId,
  runs,
  canOperate,
  canRecordResolution,
  busy,
  onIngest,
  onDecision,
  onRecordPublishCheckpoint,
  onRecordResolution,
}: RunsTabProps) {
  const [title, setTitle] = useState("");
  const [threadText, setThreadText] = useState("");
  const [resolvingRunId, setResolvingRunId] = useState<string | null>(null);
  const [rootCause, setRootCause] = useState("");
  const [fixSummary, setFixSummary] = useState("");
  const [evidenceUrl, setEvidenceUrl] = useState("");
  const [generateDraft, setGenerateDraft] = useState(true);
  const [recoveringRunId, setRecoveringRunId] = useState<string | null>(null);
  const [checkpointNotionUrl, setCheckpointNotionUrl] = useState("");
  const [checkpointJiraKey, setCheckpointJiraKey] = useState("");
  const [checkpointJiraUrl, setCheckpointJiraUrl] = useState("");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const ok = await onIngest(title, threadText);
    if (ok) {
      setTitle("");
      setThreadText("");
    }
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
                placeholder="예: 결제 웹훅 타임아웃 장애 원인 분석 및 조치"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                required
              />
              <label className="muted">대화 내용 (작성자: 내용)</label>
              <textarea
                className="textarea"
                style={{ marginBottom: 12, marginTop: 4 }}
                placeholder={"작성자: 내용을 한 줄씩 입력하거나, 위 샘플 버튼으로 예시를 불러올 수 있습니다."}
                value={threadText}
                onChange={(event) => setThreadText(event.target.value)}
                required
              />
              <button className="btn primary" type="submit" disabled={busy} style={{ width: "100%" }}>
                {busy ? "분석 중..." : "스레드 분석 실행"}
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
                  {run.analysis?.analysisSource === "llm" && (
                    <span className="badge live">AI ({run.analysis.llmProvider ?? "llm"})</span>
                  )}
                  {run.analysis?.analysisSource === "rule_demo" && <span className="badge">규칙 데모</span>}
                  {run.analysis?.analysisSource === "fallback_on_error" && (
                    <span className="badge high">AI 실패·규칙 대체</span>
                  )}
                  <span className={`badge ${run.status}`}>
                    {run.status === "publish_uncertain" ? "발행 결과 불명 (확인 필요)" : run.status}
                  </span>
                </div>
              </div>

              {run.analysis?.analysisSource === "fallback_on_error" && (
                <div className="notice-warn">
                  <strong>[경고] AI 분석 실패 — 고정 규칙 요약으로 대체됨</strong>
                  <div>
                    사유: {run.analysis.llmFailureReason ?? "LLM 호출 오류"} (에러 진단 탭에 기록됨 · 승인 전 내용을 직접
                    확인하세요)
                  </div>
                </div>
              )}

              {run.status === "publish_uncertain" && (
                <div className="notice-danger">
                  <strong>[확인 필요] 외부 발행 응답 끊김 — 중복 방지를 위해 자동 재시도 중단됨</strong>
                  <div>
                    Notion·Jira에 이미 생성되었는지 먼저 확인하세요. 미생성이라면 Outbox 탭에서 재시도하고, 이미
                    생성되었다면 아래에서 키/URL을 기록해 해당 항목을 건너뛰고 나머지를 이어서 발행할 수 있습니다.
                  </div>
                  {canOperate && (
                    <div style={{ marginTop: 8 }}>
                      {recoveringRunId !== run.id ? (
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={() => {
                            setRecoveringRunId(run.id);
                            setCheckpointNotionUrl("");
                            setCheckpointJiraKey("");
                            setCheckpointJiraUrl("");
                          }}
                        >
                          이미 생성된 항목 기록 후 이어서 발행
                        </button>
                      ) : (
                        <form
                          style={{ display: "grid", gap: 6, marginTop: 6 }}
                          onSubmit={(event) => {
                            event.preventDefault();
                            void (async () => {
                              const payload: RecordPublishCheckpointInput = {
                                ...(checkpointNotionUrl.trim() ? { notionUrl: checkpointNotionUrl.trim() } : {}),
                                ...(checkpointJiraKey.trim()
                                  ? { jiraKey: checkpointJiraKey.trim().toUpperCase() }
                                  : {}),
                                ...(checkpointJiraUrl.trim() ? { jiraUrl: checkpointJiraUrl.trim() } : {}),
                                resumePublish: true,
                              };
                              const ok = await onRecordPublishCheckpoint(run.id, payload);
                              if (ok) {
                                setRecoveringRunId(null);
                                setCheckpointNotionUrl("");
                                setCheckpointJiraKey("");
                                setCheckpointJiraUrl("");
                              }
                            })();
                          }}
                        >
                          {!run.published?.notionUrl && (
                            <input
                              className="input"
                              placeholder="이미 생성된 Notion 페이지 URL (예: https://www.notion.so/...)"
                              value={checkpointNotionUrl}
                              onChange={(event) => setCheckpointNotionUrl(event.target.value)}
                            />
                          )}
                          <input
                            className="input"
                            placeholder={`이미 생성된 Jira 티켓 키 (예: OPS-101 · 현재 ${run.published?.jiraKeys.length ?? 0}/${run.analysis?.actionItems.length ?? 0}건 기록됨)`}
                            value={checkpointJiraKey}
                            onChange={(event) => setCheckpointJiraKey(event.target.value)}
                          />
                          {checkpointJiraKey.trim().length > 0 && (
                            <input
                              className="input"
                              placeholder="Jira 티켓 URL (선택 — 비우면 JIRA_BASE_URL 기준 자동 조합)"
                              value={checkpointJiraUrl}
                              onChange={(event) => setCheckpointJiraUrl(event.target.value)}
                            />
                          )}
                          <div className="row">
                            <button
                              type="submit"
                              className="btn primary"
                              disabled={busy || (!checkpointNotionUrl.trim() && !checkpointJiraKey.trim())}
                            >
                              기록하고 나머지 이어서 발행
                            </button>
                            <button
                              type="button"
                              className="btn"
                              disabled={busy}
                              onClick={() => setRecoveringRunId(null)}
                            >
                              취소
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}
                </div>
              )}

              {run.analysis && (
                <div style={{ fontSize: 13 }}>
                  <p style={{ margin: "6px 0" }}>{run.analysis.background}</p>
                  <div className="row muted" style={{ marginBottom: 8 }}>
                    <span>타당성: {run.analysis.estimate.feasible}</span>
                    <span>·</span>
                    <span>
                      기준 단가 공수: {run.analysis.estimate.effortHoursMin}~{run.analysis.estimate.effortHoursMax}시간
                    </span>
                    <span>·</span>
                    <span>
                      기준 단가 월 비용: {run.analysis.estimate.monthlyCostKrwMin.toLocaleString()}~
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
                    {run.appliedGuardrailIds.length > 0 && (
                      <>
                        <span>·</span>
                        <span className="badge live">재발 방지 규칙 {run.appliedGuardrailIds.length}건 적용</span>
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

                  {run.published?.manualCheckpoints && run.published.manualCheckpoints.length > 0 && (
                    <div className="muted" style={{ marginBottom: 8 }}>
                      수동 체크포인트 기록:{" "}
                      {run.published.manualCheckpoints
                        .map((cp) => `${cp.target.toUpperCase()} ${cp.value} (${cp.actor})`)
                        .join(" · ")}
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
                    Notion & Jira 등록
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

              {canRecordResolution && run.status === "published" && (
                <div style={{ marginTop: 10 }}>
                  {resolvingRunId !== run.id ? (
                    <button
                      className="btn"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setResolvingRunId(run.id);
                        setRootCause("");
                        setFixSummary("");
                        setEvidenceUrl("");
                        setGenerateDraft(true);
                      }}
                    >
                      해결 기록 남기기 & 재발 방지 규칙 초안 생성
                    </button>
                  ) : (
                    <form
                      className="project-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void onRecordResolution(run.id, {
                          rootCause: rootCause.trim(),
                          fixSummary: fixSummary.trim(),
                          evidenceUrl: evidenceUrl.trim() || undefined,
                          generateDraft,
                        }).then((ok) => {
                          if (ok) {
                            setResolvingRunId(null);
                          }
                        });
                      }}
                    >
                      <div className="form-field-row">
                        <label>근본 원인 (최소 5자)</label>
                        <input
                          className="input"
                          minLength={5}
                          placeholder="예: 외부 결제 웹훅 타임아웃이 3초로 짧아 지연 시 실패"
                          value={rootCause}
                          onChange={(event) => setRootCause(event.target.value)}
                          required
                        />
                      </div>
                      <div className="form-field-row">
                        <label>적용한 조치 (최소 5자)</label>
                        <input
                          className="input"
                          minLength={5}
                          placeholder="예: 타임아웃 10초 상향 및 멱등성 키 기반 재시도 적용"
                          value={fixSummary}
                          onChange={(event) => setFixSummary(event.target.value)}
                          required
                        />
                      </div>
                      <div className="form-field-row">
                        <label>근거 링크 (선택)</label>
                        <input
                          className="input"
                          placeholder="https://github.com/..."
                          value={evidenceUrl}
                          onChange={(event) => setEvidenceUrl(event.target.value)}
                        />
                      </div>
                      <div className="form-field-actions">
                        <label className="row muted" style={{ fontSize: 12, marginRight: "auto" }}>
                          <input
                            type="checkbox"
                            checked={generateDraft}
                            onChange={(event) => setGenerateDraft(event.target.checked)}
                          />
                          <span>AI 규칙 초안 자동 생성</span>
                        </label>
                        <button className="btn" type="button" onClick={() => setResolvingRunId(null)}>
                          취소
                        </button>
                        <button className="btn primary" type="submit" disabled={busy}>
                          저장
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </article>
          ))
        )}
      </section>
    </div>
  );
}
