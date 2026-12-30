/**
 * v0.2 Extension Agent Interfaces (registered cleanly onto the same OpsGate Core).
 * Kept as strict contracts so TDD & Security agents plug in without changing Core/Outbox/Ledger.
 */

export interface TddFixProposalInput {
  issueTitle: string;
  stackTrace: string;
  recentCommitDiff?: string;
  relatedHistoryIds: string[];
}

export interface TddFixProposal {
  issueId: string;
  rootCauseSummary: string;
  reproductionTestPath: string;
  redTestPassedBeforeFix: false;
  greenTestPassedAfterFix: boolean;
  changedFiles: string[];
  prUrl?: string;
}

export interface TddCoderAgentContract {
  readonly name: "tdd-coder";
  readonly version: string;
  proposeFix(input: TddFixProposalInput): Promise<TddFixProposal>;
}

export type SecurityScannerSource = "trivy" | "gitleaks" | "dependabot" | "codeql";
export type SecuritySeverity = "critical" | "high" | "medium" | "low";
export type SecurityRecommendedAction = "rollback" | "patch_pr" | "ignore_false_positive";

export interface SecurityAssessmentInput {
  scanner: SecurityScannerSource;
  rawAlertJson: string;
}

export interface SecurityReviewResult {
  scannerSource: SecurityScannerSource;
  findingId: string;
  reachableInRuntime: boolean;
  severity: SecuritySeverity;
  recommendedAction: SecurityRecommendedAction;
  rationale: string;
}

export interface SecurityReviewerAgentContract {
  readonly name: "security-reviewer";
  readonly version: string;
  assessFinding(input: SecurityAssessmentInput): Promise<SecurityReviewResult>;
}
