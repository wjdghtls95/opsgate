import type { ConnectorStatus } from "@opsgate/shared";

interface ConnectorCardsProps {
  connectors: ConnectorStatus[];
}

export function ConnectorCards({ connectors }: ConnectorCardsProps) {
  return (
    <section className="connectors">
      {connectors.map((connector) => (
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
        </div>
      ))}
    </section>
  );
}
