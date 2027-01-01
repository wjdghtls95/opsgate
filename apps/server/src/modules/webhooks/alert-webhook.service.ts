import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  AlertmanagerWebhookSchema,
  GenericAlertWebhookSchema,
  type AlertmanagerWebhookInput,
  type AlertWebhookResponse,
  type GenericAlertWebhookInput,
  type IncomingThreadInput,
  type RunStatus,
} from "@opsgate/shared";
import { AppError } from "../../common/errors/app.error.js";
import { sha256Hex } from "../../common/utils/crypto.util.js";
import { maskSensitiveData } from "../../common/utils/masking.util.js";
import { assertSafeExternalUrl } from "../../common/utils/url-safety.util.js";
import { parseOrThrow } from "../../common/utils/validation.util.js";
import { ConfigService } from "../../config/config.service.js";
import { ProjectsRepository } from "../../database/repositories/projects.repository.js";
import { RunsRepository } from "../../database/repositories/runs.repository.js";
import { OpsGateOrchestrator } from "../agents/orchestrator.service.js";

export interface AlertWebhookAuthHeaders {
  authorization?: string;
  webhookSecret?: string;
  signature?: string;
}

interface NormalizedAlertSignal {
  projectRef?: string;
  source: string;
  title: string;
  idempotencyKey: string;
  /**
   * True when every firing alert carries an explicit outage instance timestamp (`startsAt`),
   * meaning repeat notifications of the same outage can safely deduplicate without a TTL
   * while a true recurrence automatically gets a new `startsAt` and new key.
   */
  dedupeByInstanceKey: boolean;
  firedCount: number;
  messages: Array<{ author: string; content: string; timestamp?: string }>;
}

const MIN_ALERT_SECRET_LENGTH = 16;
const MAX_DISPLAY_URL_LENGTH = 2000;
const MAX_RENDERED_ALERTS = 20;
const ALERT_TERMINAL_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour cooldown after published/rejected/failed
const STALE_IN_PROGRESS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours before stuck triaged/analyzed/approved expires
const RATE_LIMIT_WINDOW_MS = 60 * 1000;

const OPERATOR_PENDING_STATUSES: ReadonlySet<RunStatus> = new Set([
  "awaiting_approval",
  "held",
  "publish_uncertain",
]);

const IN_PROGRESS_STATUSES: ReadonlySet<RunStatus> = new Set([
  "triaged",
  "analyzed",
  "approved",
]);

const HMAC_HEX_RE = /^sha256=([0-9a-f]{64})$/i;

function constantTimeStringEqual(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left, "utf8").digest();
  const rightDigest = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

function verifyHmacSignature(secret: string, rawBody: string, headerValue: string): boolean {
  const match = HMAC_HEX_RE.exec(headerValue.trim());
  if (!match) {
    return false;
  }

  const providedHex = match[1].toLowerCase();
  const expectedHex = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");

  return timingSafeEqual(Buffer.from(providedHex, "hex"), Buffer.from(expectedHex, "hex"));
}

function sanitizeExternalLink(rawUrl: string | undefined): string | null {
  if (!rawUrl) {
    return null;
  }

  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_DISPLAY_URL_LENGTH) {
    return null;
  }

  try {
    return assertSafeExternalUrl(trimmed).toString();
  } catch {
    return null;
  }
}

function isAlertmanagerPayload(body: unknown): boolean {
  return Boolean(
    body &&
      typeof body === "object" &&
      !Array.isArray(body) &&
      Array.isArray((body as { alerts?: unknown }).alerts),
  );
}

function formatLabels(labels: Record<string, string>): string {
  const entries = Object.entries(labels)
    .filter(([key, value]) => key.trim().length > 0 && value.trim().length > 0)
    .slice(0, 12)
    .map(([key, value]) => `${key}=${maskSensitiveData(value)}`);

  return entries.join(", ");
}

@Injectable()
export class AlertWebhookService {
  private readonly rateWindowByProject = new Map<string, number[]>();

  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(ProjectsRepository) private readonly projects: ProjectsRepository,
    @Inject(RunsRepository) private readonly runs: RunsRepository,
    @Inject(OpsGateOrchestrator) private readonly orchestrator: OpsGateOrchestrator,
  ) {}

  async handleAlertWebhook(
    rawBody: string,
    body: unknown,
    headers: AlertWebhookAuthHeaders,
    queryProject?: string,
  ): Promise<AlertWebhookResponse> {
    this.assertAuthorized(rawBody, headers);

    if (isAlertmanagerPayload(body)) {
      const parsed = parseOrThrow(AlertmanagerWebhookSchema, body, {
        layer: "webhook:alerts",
        publicMessage: "Alertmanager 알람 페이로드 형식이 올바르지 않습니다",
      });
      return this.processAlertmanager(parsed, queryProject);
    }

    const parsed = parseOrThrow(GenericAlertWebhookSchema, body, {
      layer: "webhook:alerts",
      publicMessage: "알람 웹훅 페이로드 형식이 올바르지 않습니다 (title·summary 필수)",
    });
    return this.processGeneric(parsed, queryProject);
  }

  private assertAuthorized(rawBody: string, headers: AlertWebhookAuthHeaders): void {
    const secret = this.config.value.alertWebhookSecret?.trim();
    if (!secret || secret.length < MIN_ALERT_SECRET_LENGTH) {
      throw new AppError({
        code: "ALERT_WEBHOOK_NOT_CONFIGURED",
        httpStatus: 503,
        layer: "webhook:alerts",
        internalMessage: `OPSGATE_ALERT_WEBHOOK_SECRET missing or shorter than ${MIN_ALERT_SECRET_LENGTH} chars (fail-closed)`,
        publicMessage: `알람 웹훅 시크릿(OPSGATE_ALERT_WEBHOOK_SECRET)은 최소 ${MIN_ALERT_SECRET_LENGTH}자 이상으로 설정해야 합니다`,
      });
    }

    if (headers.signature !== undefined && headers.signature.trim().length > 0) {
      if (verifyHmacSignature(secret, rawBody, headers.signature)) {
        return;
      }
      throw new AppError({
        code: "ALERT_WEBHOOK_UNAUTHORIZED",
        httpStatus: 401,
        layer: "webhook:alerts",
        internalMessage: "Invalid X-OpsGate-Signature on /webhooks/alerts",
        publicMessage: "알람 웹훅 서명이 올바르지 않습니다",
      });
    }

    const bearerMatch = /^Bearer\s+(.+)$/i.exec(headers.authorization?.trim() ?? "");
    const candidateToken = bearerMatch?.[1]?.trim() || headers.webhookSecret?.trim();

    if (!candidateToken || !constantTimeStringEqual(candidateToken, secret)) {
      throw new AppError({
        code: "ALERT_WEBHOOK_UNAUTHORIZED",
        httpStatus: 401,
        layer: "webhook:alerts",
        internalMessage: "Missing or invalid token on /webhooks/alerts",
        publicMessage: "알람 웹훅 인증 토큰이 누락되었거나 올바르지 않습니다",
      });
    }
  }

  private consumeProjectRateLimit(projectId: string): void {
    const limit = this.config.value.alertWebhookRpm;
    const now = Date.now();
    const cutoff = now - RATE_LIMIT_WINDOW_MS;

    const recent = (this.rateWindowByProject.get(projectId) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= limit) {
      this.rateWindowByProject.set(projectId, recent);
      throw new AppError({
        code: "ALERT_WEBHOOK_RATE_LIMITED",
        httpStatus: 503,
        layer: "webhook:alerts",
        internalMessage: `Alert webhook rate limit exceeded for project ${projectId} (${recent.length}/${limit} per minute)`,
        publicMessage: "알람 웹훅 분당 생성 한도를 초과했습니다. 잠시 후 재시도해 주세요",
      });
    }

    recent.push(now);
    this.rateWindowByProject.set(projectId, recent);
  }

  private async processAlertmanager(
    payload: AlertmanagerWebhookInput,
    queryProject?: string,
  ): Promise<AlertWebhookResponse> {
    const firingAlerts = payload.alerts.filter((alert) => alert.status === "firing");
    if (firingAlerts.length === 0) {
      return {
        accepted: true,
        skipped: true,
        reason: "no_firing_alerts",
        firedCount: 0,
      };
    }

    const projectRef =
      queryProject?.trim() ||
      payload.commonLabels.project?.trim() ||
      firingAlerts[0]?.labels.project?.trim() ||
      undefined;

    const project = this.resolveProjectOrThrow(projectRef);

    const primaryAlertName =
      payload.commonLabels.alertname ||
      payload.groupLabels.alertname ||
      firingAlerts[0]?.labels.alertname ||
      "Alertmanager 경보";
    const severity =
      payload.commonLabels.severity || firingAlerts[0]?.labels.severity || "high";
    const suffix = firingAlerts.length > 1 ? ` 외 ${firingAlerts.length - 1}건` : "";
    const title = maskSensitiveData(`[알람:${severity}] ${primaryAlertName}${suffix}`).slice(0, 200);

    // Include `startsAt` per firing alert so repeat notifications of the same outage deduplicate
    // while a recurrence after resolution (`firing -> resolved -> firing`) creates a new run.
    const fingerprintSeed = firingAlerts
      .map((alert) => {
        const identity =
          alert.fingerprint ||
          JSON.stringify(Object.entries(alert.labels).sort(([a], [b]) => a.localeCompare(b)));
        return `${identity}@${alert.startsAt ?? ""}`;
      })
      .sort()
      .join("|");

    const idempotencyKey = `alert:am:${sha256Hex(
      `${project.id}|${payload.groupKey ?? ""}|${fingerprintSeed}`,
    ).slice(0, 24)}`;

    const safeExternalUrl = sanitizeExternalLink(payload.externalURL);
    const authorName = payload.receiver ? `alertmanager:${payload.receiver}`.slice(0, 80) : "alertmanager";
    const messages = firingAlerts.slice(0, MAX_RENDERED_ALERTS).map((alert, idx) => {
      const alertName = alert.labels.alertname || primaryAlertName;
      const alertSeverity = alert.labels.severity || severity;
      const summary = alert.annotations.summary || alert.annotations.description || "상세 설명 없음";
      const description =
        alert.annotations.description && alert.annotations.description !== summary
          ? `\n상세: ${alert.annotations.description}`
          : "";
      const labelsLine = formatLabels(alert.labels);
      const generatorLink = sanitizeExternalLink(alert.generatorURL);

      const lines = [
        `장애 경보 #${idx + 1} (${alertName}, 심각도: ${alertSeverity})`,
        `요약: ${summary}${description}`,
      ];
      if (labelsLine) {
        lines.push(`라벨: ${labelsLine}`);
      }
      if (alert.startsAt) {
        lines.push(`발생 시각: ${alert.startsAt}`);
      }
      if (generatorLink) {
        lines.push(`링크: ${generatorLink}`);
      } else if (safeExternalUrl && idx === 0) {
        lines.push(`Alertmanager: ${safeExternalUrl}`);
      }

      return {
        author: authorName,
        content: maskSensitiveData(lines.join("\n")),
        timestamp: alert.startsAt,
      };
    });

    if (firingAlerts.length > MAX_RENDERED_ALERTS) {
      messages.push({
        author: authorName,
        content: `외 ${firingAlerts.length - MAX_RENDERED_ALERTS}건 생략 (전체 ${firingAlerts.length}건 동시 발생)`,
        timestamp: undefined,
      });
    }

    const allFiringHaveStartsAt = firingAlerts.every(
      (alert) => typeof alert.startsAt === "string" && alert.startsAt.trim().length > 0,
    );

    return this.ingestNormalizedSignal(project.id, {
      projectRef,
      source: "alertmanager",
      title,
      idempotencyKey,
      dedupeByInstanceKey: allFiringHaveStartsAt,
      firedCount: firingAlerts.length,
      messages,
    });
  }

  private async processGeneric(
    payload: GenericAlertWebhookInput,
    queryProject?: string,
  ): Promise<AlertWebhookResponse> {
    if (payload.status === "resolved") {
      return {
        accepted: true,
        skipped: true,
        reason: "resolved_alert_ignored",
        firedCount: 0,
      };
    }

    const projectRef =
      queryProject?.trim() ||
      payload.projectId?.trim() ||
      payload.projectSlug?.trim() ||
      payload.labels.project?.trim() ||
      undefined;

    const project = this.resolveProjectOrThrow(projectRef);

    const dedupeSeed = payload.alertId
      ? `${project.id}|${payload.source}|${payload.alertId}`
      : `${project.id}|${payload.source}|${payload.title}|${payload.resource ?? ""}`;
    const idempotencyKey = `alert:gen:${sha256Hex(dedupeSeed).slice(0, 24)}`;

    const safeExternalUrl = sanitizeExternalLink(payload.externalUrl);
    const lines = [
      `운영 알람 수신 (출처: ${payload.source}, 심각도: ${payload.severity})`,
      payload.summary,
    ];
    if (payload.resource) {
      lines.push(`대상 리소스: ${payload.resource}`);
    }
    const labelsLine = formatLabels(payload.labels);
    if (labelsLine) {
      lines.push(`라벨: ${labelsLine}`);
    }
    if (safeExternalUrl) {
      lines.push(`참고 링크: ${safeExternalUrl}`);
    }

    const title = maskSensitiveData(`[알람:${payload.severity}] ${payload.title}`).slice(0, 200);

    return this.ingestNormalizedSignal(project.id, {
      projectRef,
      source: payload.source,
      title,
      idempotencyKey,
      dedupeByInstanceKey: false,
      firedCount: 1,
      messages: [
        {
          author: payload.source,
          content: maskSensitiveData(lines.join("\n")),
        },
      ],
    });
  }

  private resolveProjectOrThrow(projectRef: string | undefined) {
    if (projectRef) {
      const matched = this.projects.findByIdOrSlug(projectRef);
      if (!matched) {
        throw new AppError({
          code: "PROJECT_NOT_FOUND",
          httpStatus: 404,
          layer: "webhook:alerts",
          internalMessage: `Alert webhook targeted unknown project: ${projectRef}`,
          publicMessage: `알람 대상 프로젝트를 찾을 수 없습니다 (${projectRef})`,
        });
      }
      return matched;
    }

    const fallback = this.projects.findById("proj_default");
    if (!fallback) {
      throw new AppError({
        code: "PROJECT_NOT_FOUND",
        httpStatus: 404,
        layer: "webhook:alerts",
        internalMessage: "Default project proj_default not found",
        publicMessage: "기본 프로젝트를 찾을 수 없습니다",
      });
    }
    return fallback;
  }

  private async ingestNormalizedSignal(
    projectId: string,
    signal: NormalizedAlertSignal,
  ): Promise<AlertWebhookResponse> {
    const existing = this.runs.findRecentByDedupeKey(projectId, signal.idempotencyKey);
    if (existing) {
      if (signal.dedupeByInstanceKey) {
        return {
          accepted: true,
          deduplicated: true,
          projectId,
          runId: existing.id,
          status: existing.status,
          firedCount: signal.firedCount,
        };
      }

      const updatedMs = Date.parse(existing.updatedAt);
      const ageMs = Number.isFinite(updatedMs) ? Date.now() - updatedMs : Number.POSITIVE_INFINITY;
      const isOperatorPending = OPERATOR_PENDING_STATUSES.has(existing.status);
      const isFreshInProgress = IN_PROGRESS_STATUSES.has(existing.status) && ageMs < STALE_IN_PROGRESS_TTL_MS;
      const withinTerminalCooldown = ageMs < ALERT_TERMINAL_COOLDOWN_MS;

      if (isOperatorPending || isFreshInProgress || withinTerminalCooldown) {
        return {
          accepted: true,
          deduplicated: true,
          projectId,
          runId: existing.id,
          status: existing.status,
          firedCount: signal.firedCount,
        };
      }
    }

    this.consumeProjectRateLimit(projectId);

    const input: IncomingThreadInput = {
      projectId,
      source: "webhook",
      channelId: signal.source.slice(0, 80),
      threadId: signal.idempotencyKey,
      author: signal.source.slice(0, 80),
      title: signal.title,
      messages: signal.messages,
      idempotencyKey: signal.idempotencyKey,
    };

    const run = await this.orchestrator.ingestThread(input, `webhook:${signal.source}`, {
      skipDedupeCheck: Boolean(existing),
    });

    return {
      accepted: true,
      deduplicated: false,
      projectId: run.projectId,
      runId: run.id,
      status: run.status,
      firedCount: signal.firedCount,
    };
  }
}
