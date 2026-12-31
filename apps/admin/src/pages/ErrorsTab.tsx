import type { ErrorLogRecord } from "@opsgate/shared";

interface ErrorsTabProps {
  errors: ErrorLogRecord[];
  busy: boolean;
  onResolve: (errorLogId: string) => Promise<void>;
}

interface ZodIssueLike {
  path?: Array<string | number>;
  message?: string;
}

function formatReadableErrorMessage(raw: string): { summaryLines: string[]; rawJson: string | null } {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) {
    return { summaryLines: [raw], rawJson: null };
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      const lines = parsed
        .map((item) => {
          const issue = item as ZodIssueLike;
          const field = Array.isArray(issue.path) && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
          return issue.message ? `• ${field}${issue.message}` : null;
        })
        .filter((line): line is string => Boolean(line));

      if (lines.length > 0) {
        return { summaryLines: lines, rawJson: JSON.stringify(parsed, null, 2) };
      }
    } else if (parsed && typeof parsed === "object" && "message" in parsed) {
      const msg = (parsed as { message?: unknown }).message;
      if (typeof msg === "string" && msg.trim().length > 0) {
        return { summaryLines: [msg], rawJson: JSON.stringify(parsed, null, 2) };
      }
    }
    return { summaryLines: [raw], rawJson: JSON.stringify(parsed, null, 2) };
  } catch {
    return { summaryLines: [raw], rawJson: null };
  }
}

export function ErrorsTab({ errors, busy, onResolve }: ErrorsTabProps) {
  return (
    <section className="card">
      <h2 style={{ marginTop: 0, fontSize: 16 }}>내부 에러 진단 로그 (`error_logs`)</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        대외 응답에는 404/500과 traceId만 노출하고, 실제 예외 계층·원인 메시지·스택트레이스(시크릿 마스킹됨)는
        여기에만 기록됩니다.
      </p>
      {errors.length === 0 ? (
        <p className="muted">기록된 에러가 없습니다.</p>
      ) : (
        <div className="table-wrap">
          <table className="errors-table">
            <thead>
              <tr>
                <th style={{ width: "18%" }}>Trace ID</th>
                <th style={{ width: "16%" }}>HTTP / Code</th>
                <th style={{ width: "16%" }}>발생 계층 · 예외</th>
                <th style={{ width: "38%" }}>내부 원인</th>
                <th style={{ width: "12%" }}>상태</th>
              </tr>
            </thead>
            <tbody>
              {errors.map((entry) => (
                <tr key={entry.id}>
                  <td>
                    <code>{entry.traceId}</code>
                    <div className="muted">
                      {entry.requestMethod} {entry.requestPath}
                    </div>
                    {entry.projectId && <div className="muted">project: {entry.projectId}</div>}
                  </td>
                  <td>
                    <span className={`badge ${entry.httpStatus >= 500 ? "high" : "medium"}`}>
                      {entry.httpStatus} {entry.errorCode}
                    </span>
                  </td>
                  <td>
                    <strong>{entry.layer}</strong>
                    <div className="muted">{entry.exceptionName}</div>
                  </td>
                  <td>
                    {(() => {
                      const formatted = formatReadableErrorMessage(entry.internalMessage);
                      return (
                        <>
                          <div className="error-message-text">
                            {formatted.summaryLines.map((line, idx) => (
                              <div key={idx}>{line}</div>
                            ))}
                          </div>
                          {formatted.rawJson && (
                            <details style={{ marginTop: 4 }}>
                              <summary className="muted" style={{ cursor: "pointer" }}>
                                원본 JSON 보기
                              </summary>
                              <div className="code-box" style={{ marginTop: 4, maxHeight: 160 }}>
                                {formatted.rawJson}
                              </div>
                            </details>
                          )}
                        </>
                      );
                    })()}
                    {entry.stackTrace && (
                      <details style={{ marginTop: 4 }}>
                        <summary className="muted" style={{ cursor: "pointer" }}>
                          스택트레이스 보기
                        </summary>
                        <div className="code-box" style={{ marginTop: 4, maxHeight: 160 }}>
                          {entry.stackTrace}
                        </div>
                      </details>
                    )}
                  </td>
                  <td>
                    {entry.resolved ? (
                      <span className="badge live">해결됨</span>
                    ) : (
                      <button className="btn" onClick={() => void onResolve(entry.id)} disabled={busy}>
                        해결 표시
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
