import { z } from "zod";

export const AlertmanagerAlertSchema = z.object({
  status: z.enum(["firing", "resolved"]).default("firing"),
  labels: z.record(z.string(), z.string()).default({}),
  annotations: z.record(z.string(), z.string()).default({}),
  startsAt: z.string().optional(),
  endsAt: z.string().optional(),
  generatorURL: z.string().optional(),
  fingerprint: z.string().max(256).optional(),
});
export type AlertmanagerAlert = z.infer<typeof AlertmanagerAlertSchema>;

export const AlertmanagerWebhookSchema = z.object({
  version: z.string().optional(),
  groupKey: z.string().max(4096).optional(),
  status: z.enum(["firing", "resolved"]).optional(),
  receiver: z.string().max(200).optional(),
  groupLabels: z.record(z.string(), z.string()).default({}),
  commonLabels: z.record(z.string(), z.string()).default({}),
  commonAnnotations: z.record(z.string(), z.string()).default({}),
  externalURL: z.string().optional(),
  alerts: z.array(AlertmanagerAlertSchema).min(1),
});
export type AlertmanagerWebhookInput = z.infer<typeof AlertmanagerWebhookSchema>;

export const GenericAlertSeveritySchema = z.enum([
  "critical",
  "high",
  "warning",
  "medium",
  "low",
  "info",
]);
export type GenericAlertSeverity = z.infer<typeof GenericAlertSeveritySchema>;

export const GenericAlertWebhookSchema = z.object({
  source: z.string().trim().min(1).max(60).default("alert-webhook"),
  projectId: z.string().trim().min(1).max(64).optional(),
  projectSlug: z.string().trim().min(1).max(40).optional(),
  alertId: z.string().trim().min(1).max(120).optional(),
  status: z.enum(["firing", "resolved"]).default("firing"),
  severity: GenericAlertSeveritySchema.default("high"),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(6000),
  resource: z.string().trim().max(200).optional(),
  externalUrl: z.string().trim().max(500).optional(),
  labels: z.record(z.string(), z.string()).default({}),
});
export type GenericAlertWebhookInput = z.infer<typeof GenericAlertWebhookSchema>;

export interface AlertWebhookResponse {
  accepted: boolean;
  skipped?: boolean;
  reason?: string;
  deduplicated?: boolean;
  projectId?: string;
  runId?: string;
  status?: string;
  firedCount: number;
}
