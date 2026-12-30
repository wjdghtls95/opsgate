import type { ErrorLogRecord } from "@opsgate/shared";

interface ErrorsTabProps {
  errors: ErrorLogRecord[];
  busy: boolean;
  onResolve: (errorLogId: string) => Promise<void>;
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
        <table>
          <thead>
            <tr>
              <th>Trace ID</th>
              <th>HTTP / Code</th>
              <th>발생 계층 · 예외</th>
              <th>내부 원인</th>
              <th>상태</th>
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
                <td style={{ maxWidth: 420 }}>
                  <div style={{ fontSize: 12 }}>{entry.internalMessage}</div>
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
      )}
    </section>
  );
}
