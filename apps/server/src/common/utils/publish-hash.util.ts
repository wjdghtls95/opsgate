import type { AnalysisReport, PublishTargets } from "@opsgate/shared";
import { computePayloadHash } from "./crypto.util.js";

export interface PublishHashInput {
  title: string;
  analysis: AnalysisReport;
  publishTargets: PublishTargets;
}

function buildBasePublishPayload({ title, analysis, publishTargets }: PublishHashInput) {
  return {
    title,
    background: analysis.background,
    decisions: [...analysis.decisions],
    actionItems: analysis.actionItems.map((item) => ({
      title: item.title,
      description: item.description,
      priority: item.priority,
      ownerRole: item.ownerRole,
    })),
    estimate: {
      feasible: analysis.estimate.feasible,
      effortHoursMin: analysis.estimate.effortHoursMin,
      effortHoursMax: analysis.estimate.effortHoursMax,
      monthlyCostKrwMin: analysis.estimate.monthlyCostKrwMin,
      monthlyCostKrwMax: analysis.estimate.monthlyCostKrwMax,
      assumptions: [...analysis.estimate.assumptions],
      matchedRuleIds: [...analysis.estimate.matchedRuleIds],
    },
    visual: {
      kind: analysis.visual.kind,
      title: analysis.visual.title,
      previewUrl: analysis.visual.previewUrl ?? null,
    },
    publishTargets: {
      notionDatabaseId: publishTargets.notionDatabaseId ?? null,
      jiraProjectKey: publishTargets.jiraProjectKey ?? null,
    },
  };
}

/**
 * Legacy v1 hash (without `risks`) retained solely for verifying pre-existing awaiting_approval runs.
 */
export function computePublishHashV1(input: PublishHashInput): string {
  return computePayloadHash({
    version: 1,
    ...buildBasePublishPayload(input),
  });
}

/**
 * Computes a deterministic 16-char hex hash (v2) binding the approved artifacts (including `risks`)
 * and resolved external targets (Notion DB, Jira Project Key) to the approval ledger.
 */
export function computePublishHash(input: PublishHashInput): string {
  return computePayloadHash({
    version: 2,
    ...buildBasePublishPayload(input),
    risks: [...input.analysis.risks],
  });
}

/**
 * Verifies a stored publish hash against current v2 (risks-bound) or legacy v1 runs.
 * Because the version tag is hashed inside the payload, tampering with `risks` on a v2 run
 * can never match a v1 hash.
 */
export function matchesPublishHash(input: PublishHashInput, storedHash: string): boolean {
  return computePublishHash(input) === storedHash || computePublishHashV1(input) === storedHash;
}
