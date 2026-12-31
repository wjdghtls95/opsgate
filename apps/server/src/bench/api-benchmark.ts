import "reflect-metadata";
import type { AddressInfo } from "node:net";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../app.module.js";
import { configureOpsGateApp } from "../bootstrap/configure-app.js";
import { loadConfig } from "../config/config.loader.js";
import { MockDocsAdapter, MockMessengerAdapter, MockTrackerAdapter } from "../integrations/mock/mock.adapters.js";

export interface EndpointBench {
  id: string;
  label: string;
  iterations: number;
  p50Ms: number;
  p95Ms: number;
  avgMs: number;
  rps: number;
}

interface LoopMeasurement {
  samples: number[];
  wallMs: number;
}

interface BenchmarkRunRef {
  id: string;
  payloadHash: string;
}

interface IngestBenchmarkResponse {
  run: BenchmarkRunRef;
}

function summarize(id: string, label: string, samples: number[], totalWallMs: number): EndpointBench {
  const sorted = [...samples].sort((a, b) => a - b);
  const pickPercentile = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
  const total = samples.reduce((acc, value) => acc + value, 0);
  const round2 = (value: number) => Math.round(value * 100) / 100;

  return {
    id,
    label,
    iterations: samples.length,
    p50Ms: round2(pickPercentile(0.5)),
    p95Ms: round2(pickPercentile(0.95)),
    avgMs: round2(total / Math.max(1, samples.length)),
    rps: Math.round((samples.length / Math.max(0.001, totalWallMs / 1000)) * 10) / 10,
  };
}

async function measureLoop(
  iterations: number,
  fn: (index: number) => Promise<void>,
): Promise<LoopMeasurement> {
  const samples: number[] = [];
  const wallStart = performance.now();

  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    await fn(i);
    samples.push(performance.now() - t0);
  }

  return { samples, wallMs: performance.now() - wallStart };
}

async function main(): Promise<void> {
  const email = "owner@opsgate.local";
  const password = "BenchOwner!2026Strong";

  const config = loadConfig({
    NODE_ENV: "test",
    OPSGATE_DB_PATH: ":memory:",
    OPSGATE_BOOTSTRAP_EMAIL: email,
    OPSGATE_BOOTSTRAP_PASSWORD: password,
    OPSGATE_ALLOW_SELF_APPROVAL: "true",
  });

  const app = await NestFactory.create(
    AppModule.register({
      config,
      docs: new MockDocsAdapter(),
      messenger: new MockMessengerAdapter(),
      tracker: new MockTrackerAdapter(),
      outboxBackoffMs: 0,
    }),
    { bodyParser: false, logger: false },
  );

  configureOpsGateApp(app, { serveAdmin: false, enableSwagger: false });
  await app.listen(0, "127.0.0.1");

  const address = app.getHttpServer().address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    const cookie = setCookie.split(";")[0];

    for (let i = 0; i < 8; i += 1) {
      await fetch(`${baseUrl}/api/health`);
      await fetch(`${baseUrl}/api/runs`, { headers: { Cookie: cookie } });
    }

    const healthLoop = await measureLoop(100, async () => {
      const response = await fetch(`${baseUrl}/api/health`);

      if (!response.ok) {
        throw new Error(`health ${response.status}`);
      }

      await response.arrayBuffer();
    });

    const createdRuns: BenchmarkRunRef[] = [];

    const ingestLoop = await measureLoop(30, async (index) => {
      const response = await fetch(`${baseUrl}/api/runs/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          projectId: "proj_default",
          source: "admin",
          channelId: "bench-ch",
          threadId: `bench-th-${index}`,
          author: "bench",
          title: `벤치마크 CS 문의 분석 #${index}`,
          messages: [
            { author: "cs", content: "반납연기 45건, 배송문의 28건, 파손 12건 발생했습니다." },
            { author: "ops", content: "자동화 비용과 공수 추정 후 Notion·Jira에 올려 주세요." },
          ],
        }),
      });

      if (!response.ok) {
        throw new Error(`ingest ${response.status}`);
      }

      const json = (await response.json()) as IngestBenchmarkResponse;
      createdRuns.push({ id: json.run.id, payloadHash: json.run.payloadHash });
    });

    const approveCount = Math.min(20, createdRuns.length);

    const approveLoop = await measureLoop(approveCount, async (index) => {
      const target = createdRuns[index];
      const response = await fetch(`${baseUrl}/api/runs/${target.id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ decision: "approved", expectedHash: target.payloadHash }),
      });

      if (!response.ok) {
        throw new Error(`approve ${response.status}`);
      }

      await response.arrayBuffer();
    });

    const listLoop = await measureLoop(100, async () => {
      const response = await fetch(`${baseUrl}/api/runs?projectId=proj_default`, {
        headers: { Cookie: cookie },
      });

      if (!response.ok) {
        throw new Error(`runs ${response.status}`);
      }

      await response.arrayBuffer();
    });

    const results: EndpointBench[] = [
      summarize("health", "GET /api/health", healthLoop.samples, healthLoop.wallMs),
      summarize("runs_list", "GET /api/runs (인증+SQLite)", listLoop.samples, listLoop.wallMs),
      summarize("ingest", "POST /api/runs/ingest (에이전트 파이프라인)", ingestLoop.samples, ingestLoop.wallMs),
      summarize("approve", "POST /api/runs/:id/approve (승인+발행+Outbox)", approveLoop.samples, approveLoop.wallMs),
    ];

    process.stdout.write(JSON.stringify({ benchmarks: results }) + "\n");
  } finally {
    await app.close();
  }
}

void main();
