import type { AnalysisReport, PublishTargets } from "@opsgate/shared";
import { computePayloadHash } from "./crypto.util.js";

export interface PublishHashInput {
  title: string;
  analysis: AnalysisReport;
  publishTargets: PublishTargets;
}

/**
 * Computes a deterministic 16-char hex hash binding the exact human-approved artifacts
 * and resolved external targets (Notion DB, Jira Project Key) to the approval ledger.
 */
export function computePublishHash({ title, analysis, publishTargets }: PublishHashInput): string {
  return computePayloadHash({
    version: 1,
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
  });
}
