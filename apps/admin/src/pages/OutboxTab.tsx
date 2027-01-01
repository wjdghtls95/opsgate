import type { OutboxJob } from "@opsgate/shared";

interface OutboxTabProps {
  jobs: OutboxJob[];
  canOperate: boolean;
  busy: boolean;
  onRetry: (jobId: string) => Promise<void>;
}

function isUncertainPublishJob(job: OutboxJob): boolean {
  if (job.target !== "publish") {
    return false;
  }
  const errText = job.lastError ?? "";
  return (
    job.status === "dlq" ||
    /uncertain|timeout|timed out|PUBLISH_OUTCOME_UNCERTAIN|502|503|504/i.test(errText)
  );
}

export function OutboxTab({ jobs, canOperate, busy, onRetry }: OutboxTabProps) {
  function handleRetryClick(job: OutboxJob) {
    if (isUncertainPublishJob(job)) {
      const confirmed = window.confirm(
        "⚠️ 중복 생성 주의!\n\n" +
          "이 발행 작업은 응답 끊김·게이트웨이 오류로 중단되었습니다.\n" +
          "외부 Notion/Jira에 이미 생성된 항목이 있다면 여기서 바로 재시도할 경우 중복 생성됩니다.\n\n" +
          "• 이미 생성된 경우: [실행 & 승인 원장] 탭의 '이미 생성된 항목 기록 후 이어서 발행'을 사용하세요.\n" +
          "• 실제로 미생성임을 확인한 경우에만 [확인]을 눌러 재시도하세요.",
      );
      if (!confirmed) {
        return;
      }
    }
    void onRetry(job.id);
  }

  return (
    <section className="card">
      <h2 style={{ marginTop: 0, fontSize: 16 }}>Outbox 알림 큐 & DLQ ({jobs.length})</h2>
      <p className="muted" style={{ marginTop: 0, marginBottom: 12, fontSize: 13 }}>
        발행(<code>publish</code>) DLQ 작업을 바로 재시도하면 외부 Notion·Jira에 이미 생성된 항목이 중복될 수
        있습니다. 먼저 외부 생성 여부를 확인하고, 이미 생성됐다면 <strong>실행 & 승인 원장</strong> 탭에서 키/URL을
        기록해 이어서 발행하세요.
      </p>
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
            {jobs.map((job) => {
              const uncertain = isUncertainPublishJob(job);
              return (
                <tr key={job.id}>
                  <td>{job.id}</td>
                  <td className="muted">{job.idempotencyKey}</td>
                  <td>
                    <span className={`badge ${job.status}`}>{job.status}</span>
                    {uncertain && (
                      <div style={{ marginTop: 4 }}>
                        <span className="badge high">⚠️ 중복 생성 주의</span>
                      </div>
                    )}
                  </td>
                  <td>
                    {job.attempts}/{job.maxAttempts}
                  </td>
                  <td className="muted">{job.lastError ?? "-"}</td>
                  <td>
                    {canOperate && (job.status === "dlq" || job.status === "failed") && (
                      <button
                        className={uncertain ? "btn danger" : "btn"}
                        onClick={() => handleRetryClick(job)}
                        disabled={busy}
                      >
                        {uncertain ? "미생성 확인 후 재시도" : "재시도"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
