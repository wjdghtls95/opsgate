import { z } from "zod";

export type ConnectorName = "llm" | "discord" | "notion" | "jira";
export type ConnectorMode = "live" | "mock";

export interface ConnectorStatus {
  name: ConnectorName;
  mode: ConnectorMode;
  label: string;
  missingKeys: string[];
}

export const ConnectorCheckTargetSchema = z.enum(["all", "llm", "discord", "notion", "jira"]);
export type ConnectorCheckTarget = z.infer<typeof ConnectorCheckTargetSchema>;

export interface ConnectorCheckResult {
  name: ConnectorName;
  mode: ConnectorMode;
  provider: string;
  ok: boolean;
  latencyMs: number;
  detail: string;
  checkedAt: string;
}
