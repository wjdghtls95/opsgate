import type { OutboxJob } from "@opsgate/shared";

interface OutboxTabProps {
  jobs: OutboxJob[];
  canOperate: boolean;
  busy: boolean;
  onRetry: (jobId: string) => Promise<void>;
}

export function OutboxTab({ jobs, canOperate, busy, onRetry }: OutboxTabProps) {
  return (
    <section className="card">
      <h2 style={{ marginTop: 0, fontSize: 16 }}>Outbox 알림 큐 & DLQ ({jobs.length})</h2>
      {jobs.length === 0 ? (
        <p className="muted">발송 대기 또는 완료된 알림이 없습니다.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Job ID</th>
              <th>Idempotency Key</th>
              <th>상태</th>
              <th>시도</th>
              <th>오류</th>
              <th>조치</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((job) => (
              <tr key={job.id}>
                <td>{job.id}</td>
                <td className="muted">{job.idempotencyKey}</td>
                <td>
                  <span className={`badge ${job.status}`}>{job.status}</span>
                </td>
                <td>
                  {job.attempts}/{job.maxAttempts}
                </td>
                <td className="muted">{job.lastError ?? "-"}</td>
                <td>
                  {canOperate && (job.status === "dlq" || job.status === "failed") && (
                    <button className="btn" onClick={() => void onRetry(job.id)} disabled={busy}>
                      재시도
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
