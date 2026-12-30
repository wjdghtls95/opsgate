import type { ConnectorCheckResult, ConnectorName, ConnectorStatus } from "@opsgate/shared";

interface ConnectorCardsProps {
  connectors: ConnectorStatus[];
  checkResults: Partial<Record<ConnectorName, ConnectorCheckResult>>;
  checkingTarget: ConnectorName | null;
  canOperate: boolean;
  onCheckConnector: (target: ConnectorName) => Promise<void>;
}

export function ConnectorCards({
  connectors,
  checkResults,
  checkingTarget,
  canOperate,
  onCheckConnector,
}: ConnectorCardsProps) {
  return (
    <section className="connectors">
      {connectors.map((connector) => {
        const result = checkResults[connector.name];
        const isChecking = checkingTarget === connector.name;

        return (
          <div className="card" key={connector.name}>
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
              <strong>{connector.name.toUpperCase()}</strong>
              <span className={`badge ${connector.mode}`}>{connector.mode}</span>
            </div>
            <div style={{ fontSize: 13 }}>{connector.label}</div>
            {connector.missingKeys.length > 0 && (
              <div className="muted" style={{ marginTop: 6 }}>
                키 연결 시 Live 전환: {connector.missingKeys.join(", ")}
              </div>
            )}
            {canOperate && (
              <div className="row" style={{ marginTop: 10, justifyContent: "space-between" }}>
                <button
                  className="btn"
                  type="button"
                  disabled={checkingTarget !== null}
                  onClick={() => void onCheckConnector(connector.name)}
                >
                  {isChecking ? "확인 중..." : "연결 테스트"}
                </button>
                {result && (
                  <span className={`badge ${result.ok ? "live" : "high"}`}>
                    {result.ok ? `OK · ${result.latencyMs}ms` : `FAIL · ${result.latencyMs}ms`}
                  </span>
                )}
              </div>
            )}
            {result && (
              <div className="muted" style={{ marginTop: 6, fontSize: 12 }}>
                {result.detail}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
