export type ConnectorName = "llm" | "discord" | "notion" | "jira";
export type ConnectorMode = "live" | "mock";

export interface ConnectorStatus {
  name: ConnectorName;
  mode: ConnectorMode;
  label: string;
  missingKeys: string[];
}
