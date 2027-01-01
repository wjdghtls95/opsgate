#!/usr/bin/env node
/**
 * OpsGate Before/After Performance Benchmark, Test-Speed Budget & Screenshot Generator.
 *
 * Usage:
 *   pnpm metrics:check -- --label "인덱스 추가 후"   # Measure & diff vs baseline + render HTML & PNG screenshot
 *   pnpm metrics:save  -- --label "초기 NestJS 기준" # Measure, render HTML & PNG, archive screenshot, update baseline
 *   LABEL="작업명" pnpm metrics:check
 */
import { execFileSync, execSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const METRICS_DIR = join(ROOT, "metrics");
const SCREENSHOTS_DIR = join(METRICS_DIR, "screenshots");
const BASELINE_PATH = join(METRICS_DIR, "baseline.json");
const HISTORY_PATH = join(METRICS_DIR, "history.jsonl");
const LATEST_HTML_PATH = join(METRICS_DIR, "latest-report.html");
const LATEST_PNG_PATH = join(METRICS_DIR, "latest-report.png");

const args = process.argv.slice(2);
const mode = args[0] === "save" ? "save" : "check";

function parseLabel(argv) {
  const idx = argv.indexOf("--label");
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1].trim();
  const eq = argv.find((a) => a.startsWith("--label="));
  if (eq) return eq.slice("--label=".length).trim();
  if (process.env.LABEL && process.env.LABEL.trim()) return process.env.LABEL.trim();
  return mode === "save" ? "기준선 저장" : "변경 후 측정";
}

const label = parseLabel(args);

const BUDGETS = {
  unitMs: 2000,
  integrationMs: 5000,
  totalTestMs: 7000,
  adminBundleKb: 350,
  healthP95Ms: 25,
  ingestP95Ms: 80,
};

function runTimed(cmd) {
  const t0 = performance.now();
  const out = execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { ms: Math.round(performance.now() - t0), out };
}

function parseVitestJson(cmd) {
  const t0 = performance.now();
  const out = execSync(`${cmd} --reporter=json`, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const wallMs = Math.round(performance.now() - t0);
  const start = out.indexOf("{");
  const data = JSON.parse(out.slice(start));
  const tests = [];
  for (const suite of data.testResults ?? []) {
    for (const a of suite.assertionResults ?? []) {
      tests.push({ name: a.title || a.fullName, durationMs: Math.round(a.duration ?? 0), status: a.status });
    }
  }
  tests.sort((a, b) => b.durationMs - a.durationMs);
  return {
    wallMs,
    passed: data.numPassedTests ?? 0,
    failed: data.numFailedTests ?? 0,
    slowest: tests.slice(0, 3),
  };
}

function runApiBenchmark() {
  const builtBench = join(ROOT, "apps/server/dist/bench/api-benchmark.js");
  const cmd = existsSync(builtBench)
    ? `node --no-warnings ${builtBench}`
    : "pnpm --filter @opsgate/server exec tsx src/bench/api-benchmark.ts";
  const out = execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const start = out.indexOf("{");
  const parsed = JSON.parse(out.slice(start));
  return parsed.benchmarks ?? [];
}

function measureAdminBundleKb() {
  const assetsDir = join(ROOT, "apps/admin/dist/assets");
  if (!existsSync(assetsDir)) return 0;
  let bytes = 0;
  for (const f of readdirSync(assetsDir)) {
    if (f.endsWith(".js") || f.endsWith(".css")) {
      bytes += statSync(join(assetsDir, f)).size;
    }
  }
  return Math.round((bytes / 1024) * 10) / 10;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function calcDelta(nowVal, prevVal, lowerIsBetter = true) {
  if (prevVal === undefined || prevVal === null) {
    return { text: "초기 기준", tone: "neutral", pct: 0, delta: 0 };
  }
  const delta = Math.round((nowVal - prevVal) * 100) / 100;
  const pct = prevVal > 0 ? Math.round(((nowVal - prevVal) / prevVal) * 1000) / 10 : 0;
  const sign = delta > 0 ? "+" : "";
  const improved = lowerIsBetter ? delta < 0 : delta > 0;
  const regressed = lowerIsBetter ? delta > 0 : delta < 0;
  const significant = Math.abs(pct) >= 5;
  const tone = !significant ? "neutral" : improved ? "good" : regressed ? "bad" : "neutral";
  return {
    text: `${sign}${delta} (${sign}${pct}%)`,
    tone,
    pct,
    delta,
  };
}

function fmtConsoleDiff(nowVal, prevVal, unitLabel, lowerIsBetter = true) {
  if (prevVal === undefined || prevVal === null) return `${nowVal}${unitLabel} (초기 기준)`;
  const d = calcDelta(nowVal, prevVal, lowerIsBetter);
  const warn = lowerIsBetter && d.pct >= 30 && Math.abs(d.delta) >= 5 ? " [느려짐]" : "";
  const fast = lowerIsBetter && d.pct <= -15 ? " [개선]" : !lowerIsBetter && d.pct >= 15 ? " [개선]" : "";
  return `${prevVal}${unitLabel} -> ${nowVal}${unitLabel} (${d.text})${warn}${fast}`;
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);

  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  return null;
}

function slugify(text) {
  const ascii = text
    .toLowerCase()
    .replace(/[^a-z0-9가-힣]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return ascii || "snapshot";
}

function buildHtmlReport(current, prev, history) {
  const prevById = new Map((prev?.apiBenchmarks ?? []).map((b) => [b.id, b]));
  const maxP95 = Math.max(
    1,
    ...current.apiBenchmarks.flatMap((b) => [b.p95Ms, prevById.get(b.id)?.p95Ms ?? 0]),
  );

  const kpiCards = [
    {
      title: "전체 테스트 시간",
      value: `${current.totalTestMs} ms`,
      sub: `유닛 ${current.unitTests}개 + 통합 ${current.integrationTests}개`,
      d: calcDelta(current.totalTestMs, prev?.totalTestMs, true),
    },
    {
      title: "핵심 파이프라인 p95",
      value: `${current.apiBenchmarks.find((b) => b.id === "ingest")?.p95Ms ?? 0} ms`,
      sub: "POST /api/runs/ingest",
      d: calcDelta(
        current.apiBenchmarks.find((b) => b.id === "ingest")?.p95Ms,
        prevById.get("ingest")?.p95Ms,
        true,
      ),
    },
    {
      title: "헬스체크 처리량 (RPS)",
      value: `${current.apiBenchmarks.find((b) => b.id === "health")?.rps ?? 0} req/s`,
      sub: "GET /api/health",
      d: calcDelta(
        current.apiBenchmarks.find((b) => b.id === "health")?.rps,
        prevById.get("health")?.rps,
        false,
      ),
    },
    {
      title: "어드민 번들 크기",
      value: `${current.adminBundleKb} KB`,
      sub: `OSS 스캔 ${current.ossScanMs}ms`,
      d: calcDelta(current.adminBundleKb, prev?.adminBundleKb, true),
    },
  ];

  const barRows = current.apiBenchmarks
    .map((b) => {
      const old = prevById.get(b.id);
      const afterW = Math.max(4, Math.round((b.p95Ms / maxP95) * 100));
      const beforeW = old ? Math.max(4, Math.round((old.p95Ms / maxP95) * 100)) : 0;
      const d = calcDelta(b.p95Ms, old?.p95Ms, true);
      return `
        <div class="bar-row">
          <div class="bar-meta">
            <strong>${escapeHtml(b.label)}</strong>
            <span class="pill ${d.tone}">${escapeHtml(d.text)}</span>
          </div>
          ${
            old
              ? `<div class="bar-track"><span class="bar-tag">Before</span><div class="bar-bg"><div class="bar-fill before" style="width:${beforeW}%"></div></div><span class="bar-val">${old.p95Ms} ms</span></div>`
              : ""
          }
          <div class="bar-track"><span class="bar-tag">After</span><div class="bar-bg"><div class="bar-fill after" style="width:${afterW}%"></div></div><span class="bar-val">${b.p95Ms} ms</span></div>
        </div>
      `;
    })
    .join("");

  const apiTableRows = current.apiBenchmarks
    .map((b) => {
      const old = prevById.get(b.id);
      const dP95 = calcDelta(b.p95Ms, old?.p95Ms, true);
      const dRps = calcDelta(b.rps, old?.rps, false);
      return `
        <tr>
          <td><strong>${escapeHtml(b.label)}</strong><div class="sub">${b.iterations}회 측정</div></td>
          <td>${old ? `${old.p50Ms} / ${old.p95Ms} ms` : "-"}</td>
          <td><strong>${b.p50Ms} / ${b.p95Ms} ms</strong></td>
          <td><span class="pill ${dP95.tone}">${escapeHtml(dP95.text)}</span></td>
          <td>${old ? `${old.rps}` : "-"} → <strong>${b.rps}</strong> req/s <span class="pill ${dRps.tone}">${escapeHtml(dRps.text)}</span></td>
        </tr>
      `;
    })
    .join("");

  const sysRows = [
    ["유닛 테스트 (" + current.unitTests + "개)", prev?.unitMs, current.unitMs, "ms", `${BUDGETS.unitMs}ms`],
    ["통합·보안 테스트 (" + current.integrationTests + "개)", prev?.integrationMs, current.integrationMs, "ms", `${BUDGETS.integrationMs}ms`],
    ["OSS 유출 스캔", prev?.ossScanMs, current.ossScanMs, "ms", "-"],
    ["어드민 번들 크기", prev?.adminBundleKb, current.adminBundleKb, "KB", `${BUDGETS.adminBundleKb}KB`],
  ]
    .map(([name, beforeVal, afterVal, unit, budget]) => {
      const d = calcDelta(afterVal, beforeVal, true);
      return `
        <tr>
          <td>${escapeHtml(name)}</td>
          <td>${beforeVal !== undefined && beforeVal !== null ? `${beforeVal} ${unit}` : "-"}</td>
          <td><strong>${afterVal} ${unit}</strong></td>
          <td><span class="pill ${d.tone}">${escapeHtml(d.text)}</span></td>
          <td class="sub">${escapeHtml(budget)}</td>
        </tr>
      `;
    })
    .join("");

  const recentHistory = history
    .slice(-5)
    .reverse()
    .map((h) => {
      const ingestP95 = (h.apiBenchmarks ?? []).find((b) => b.id === "ingest")?.p95Ms ?? "-";
      return `
        <tr>
          <td class="sub">${escapeHtml((h.measuredAt ?? "").replace("T", " ").slice(0, 19))}</td>
          <td><strong>${escapeHtml(h.label ?? "기록")}</strong></td>
          <td>${h.totalTestMs ?? "-"} ms (${h.totalTests ?? "-"}개)</td>
          <td>${ingestP95} ms</td>
          <td>${h.adminBundleKb ?? "-"} KB</td>
        </tr>
      `;
    })
    .join("");

  const beforeBanner = prev
    ? `<strong>Before:</strong> ${escapeHtml(prev.label ?? "이전 기준선")} (${escapeHtml(prev.measuredAt.replace("T", " ").slice(0, 19))})`
    : `<strong>Before:</strong> 초기 기준선 없음 (이번 측정을 기준으로 비교 시작)`;

  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <title>OpsGate Performance Diff Report</title>
  <style>
    :root {
      --bg: #f4f6f4;
      --card: #ffffff;
      --ink: #161b17;
      --muted: #5c665e;
      --line: #dfe5e0;
      --accent: #2e6650;
      --good-bg: #e7f6ee;
      --good-ink: #166534;
      --bad-bg: #fee2e2;
      --bad-ink: #991b1b;
      --neu-bg: #eef1ef;
      --neu-ink: #475569;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 28px;
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Pretendard", sans-serif;
      font-size: 13px;
    }
    .wrap { max-width: 1220px; margin: 0 auto; }
    .top {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      margin-bottom: 16px;
      padding-bottom: 12px;
      border-bottom: 2px solid var(--accent);
    }
    .top h1 { margin: 0; font-size: 22px; letter-spacing: -0.02em; }
    .top .meta { color: var(--muted); font-size: 12px; text-align: right; line-height: 1.5; }
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 16px; }
    .card {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 14px 16px;
    }
    .kpi-title { font-size: 12px; color: var(--muted); margin-bottom: 4px; }
    .kpi-val { font-size: 22px; font-weight: 800; letter-spacing: -0.02em; margin-bottom: 6px; }
    .grid2 { display: grid; grid-template-columns: 1.15fr 1fr; gap: 14px; margin-bottom: 14px; }
    h2 { margin: 0 0 10px; font-size: 15px; }
    .sub { color: var(--muted); font-size: 11px; }
    .pill {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
    }
    .pill.good { background: var(--good-bg); color: var(--good-ink); }
    .pill.bad { background: var(--bad-bg); color: var(--bad-ink); }
    .pill.neutral { background: var(--neu-bg); color: var(--neu-ink); }
    .bar-row { margin-bottom: 12px; }
    .bar-meta { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; font-size: 12px; }
    .bar-track { display: grid; grid-template-columns: 46px 1fr 62px; align-items: center; gap: 8px; margin-bottom: 3px; }
    .bar-tag { font-size: 11px; color: var(--muted); }
    .bar-bg { height: 10px; background: #eef1ef; border-radius: 999px; overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 999px; }
    .bar-fill.before { background: #94a3b8; }
    .bar-fill.after { background: var(--accent); }
    .bar-val { font-size: 11px; font-weight: 700; text-align: right; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--line); }
    th { color: var(--muted); font-weight: 700; font-size: 11px; text-transform: uppercase; }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="top">
      <div>
        <h1>OpsGate Performance Before → After Report</h1>
        <div class="sub">${beforeBanner} &nbsp;|&nbsp; <strong>After:</strong> ${escapeHtml(current.label)} (${escapeHtml(current.measuredAt.replace("T", " ").slice(0, 19))})</div>
      </div>
      <div class="meta">
        <div>NestJS + Node SQLite + Vitest</div>
        <div>낮을수록 좋음: ms / KB &nbsp;·&nbsp; 높을수록 좋음: req/s</div>
      </div>
    </header>

    <section class="kpis">
      ${kpiCards
        .map(
          (k) => `
        <div class="card">
          <div class="kpi-title">${escapeHtml(k.title)}</div>
          <div class="kpi-val">${escapeHtml(k.value)}</div>
          <div><span class="pill ${k.d.tone}">${escapeHtml(k.d.text)}</span> <span class="sub">${escapeHtml(k.sub)}</span></div>
        </div>
      `,
        )
        .join("")}
    </section>

    <section class="grid2">
      <div class="card">
        <h2>API p95 응답 시간 비교 (Before vs After)</h2>
        ${barRows}
      </div>
      <div class="card">
        <h2>테스트 · 빌드 · 보안 스캔 속도</h2>
        <table>
          <thead><tr><th>항목</th><th>Before</th><th>After</th><th>변화</th><th>예산</th></tr></thead>
          <tbody>${sysRows}</tbody>
        </table>
        <div style="margin-top:10px;">
          <div class="sub" style="font-weight:700; margin-bottom:4px;">가장 느린 테스트 Top 3</div>
          ${current.slowestTests
            .map((t) => `<div class="sub">• <strong>${t.durationMs}ms</strong> — ${escapeHtml(t.name.slice(0, 76))}</div>`)
            .join("")}
        </div>
      </div>
    </section>

    <section class="card" style="margin-bottom: 14px;">
      <h2>API 실측 퍼포먼스 상세 (p50 / p95 / 초당 처리량 RPS)</h2>
      <table>
        <thead><tr><th>엔드포인트</th><th>Before (p50/p95)</th><th>After (p50/p95)</th><th>p95 변화</th><th>처리량 (RPS)</th></tr></thead>
        <tbody>${apiTableRows}</tbody>
      </table>
    </section>

    ${
      recentHistory
        ? `<section class="card">
      <h2>최근 작업별 퍼포먼스 누적 이력 (metrics/history.jsonl)</h2>
      <table>
        <thead><tr><th>시각 (UTC)</th><th>작업 라벨</th><th>전체 테스트</th><th>Ingest p95</th><th>번들 크기</th></tr></thead>
        <tbody>${recentHistory}</tbody>
      </table>
    </section>`
        : ""
    }
  </div>
</body>
</html>
`;
}

function captureScreenshot(htmlPath, pngPath) {
  const chrome = findChromeBinary();
  if (!chrome) return { captured: false, reason: "Chrome/Chromium binary not found (HTML report generated)" };
  try {
    execFileSync(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--hide-scrollbars",
        "--window-size=1280,960",
        "--force-device-scale-factor=2",
        `--screenshot=${pngPath}`,
        pathToFileURL(htmlPath).href,
      ],
      { stdio: ["ignore", "pipe", "pipe"], timeout: 15000 },
    );
    return { captured: existsSync(pngPath), reason: "ok" };
  } catch (err) {
    return { captured: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

// ---- Execute Measurements ----
const apiBenchmarks = runApiBenchmark();
const unit = parseVitestJson("pnpm --filter @opsgate/server exec vitest run test/unit");
const integration = parseVitestJson("pnpm --filter @opsgate/server exec vitest run test/integration");
const oss = runTimed("node scripts/check-oss.mjs");
const adminBundleKb = measureAdminBundleKb();

const current = {
  measuredAt: new Date().toISOString(),
  label,
  unitTests: unit.passed,
  unitMs: unit.wallMs,
  integrationTests: integration.passed,
  integrationMs: integration.wallMs,
  totalTests: unit.passed + integration.passed,
  totalTestMs: unit.wallMs + integration.wallMs,
  ossScanMs: oss.ms,
  adminBundleKb,
  apiBenchmarks,
  slowestTests: [...unit.slowest, ...integration.slowest]
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, 3),
};

const prev = existsSync(BASELINE_PATH) ? JSON.parse(readFileSync(BASELINE_PATH, "utf8")) : null;
const history = existsSync(HISTORY_PATH)
  ? readFileSync(HISTORY_PATH, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  : [];

const prevBenchMap = new Map((prev?.apiBenchmarks ?? []).map((b) => [b.id, b]));

console.log(`\n=== OpsGate 퍼포먼스·속도 비교 리포트 (${prev?.label ?? "초기"} -> ${current.label}) ===`);
console.log("\n[1. 실제 API 응답 속도 & 처리량 (Before -> After)]");
for (const b of current.apiBenchmarks) {
  const old = prevBenchMap.get(b.id);
  console.log(`- ${b.label}`);
  console.log(`    p50: ${fmtConsoleDiff(b.p50Ms, old?.p50Ms, "ms")} | p95: ${fmtConsoleDiff(b.p95Ms, old?.p95Ms, "ms")} | RPS: ${fmtConsoleDiff(b.rps, old?.rps, " req/s", false)}`);
}

console.log("\n[2. 테스트 · 보안 스캔 · 번들 (Before -> After)]");
console.log(`- 유닛 테스트(${current.unitTests}개):      ${fmtConsoleDiff(current.unitMs, prev?.unitMs, "ms")}`);
console.log(`- 통합 테스트(${current.integrationTests}개):      ${fmtConsoleDiff(current.integrationMs, prev?.integrationMs, "ms")}`);
console.log(`- 전체 테스트(${current.totalTests}개):      ${fmtConsoleDiff(current.totalTestMs, prev?.totalTestMs, "ms")}`);
console.log(`- OSS 유출 스캔:        ${fmtConsoleDiff(current.ossScanMs, prev?.ossScanMs, "ms")}`);
console.log(`- 어드민 번들 크기:     ${fmtConsoleDiff(current.adminBundleKb, prev?.adminBundleKb, "KB")}`);

console.log("\n[3. 가장 느린 테스트 Top 3]");
for (const t of current.slowestTests) {
  console.log(`  - ${t.durationMs}ms | ${t.name}`);
}

const budgetWarnings = [];
if (current.unitMs > BUDGETS.unitMs) budgetWarnings.push(`유닛 테스트 ${current.unitMs}ms > 예산 ${BUDGETS.unitMs}ms`);
if (current.integrationMs > BUDGETS.integrationMs) budgetWarnings.push(`통합 테스트 ${current.integrationMs}ms > 예산 ${BUDGETS.integrationMs}ms`);
if (current.totalTestMs > BUDGETS.totalTestMs) budgetWarnings.push(`전체 테스트 ${current.totalTestMs}ms > 예산 ${BUDGETS.totalTestMs}ms`);
if (current.adminBundleKb > BUDGETS.adminBundleKb) budgetWarnings.push(`어드민 번들 ${current.adminBundleKb}KB > 예산 ${BUDGETS.adminBundleKb}KB`);
const healthP95 = current.apiBenchmarks.find((b) => b.id === "health")?.p95Ms ?? 0;
const ingestP95 = current.apiBenchmarks.find((b) => b.id === "ingest")?.p95Ms ?? 0;
if (healthP95 > BUDGETS.healthP95Ms) budgetWarnings.push(`GET /api/health p95 ${healthP95}ms > 예산 ${BUDGETS.healthP95Ms}ms`);
if (ingestP95 > BUDGETS.ingestP95Ms) budgetWarnings.push(`POST /api/runs/ingest p95 ${ingestP95}ms > 예산 ${BUDGETS.ingestP95Ms}ms`);

if (budgetWarnings.length > 0) {
  console.warn("\n[WARN] 성능 예산 초과:");
  for (const w of budgetWarnings) console.warn(`  - ${w}`);
} else {
  console.log("\n[PASS] 모든 API 응답·테스트·번들 예산 범위 안입니다.");
}

// ---- Render HTML + Retina PNG Screenshot ----
mkdirSync(METRICS_DIR, { recursive: true });
mkdirSync(SCREENSHOTS_DIR, { recursive: true });

const nextHistory = mode === "save" ? [...history, current] : history;
const html = buildHtmlReport(current, prev, nextHistory);
writeFileSync(LATEST_HTML_PATH, html, "utf8");

const shot = captureScreenshot(LATEST_HTML_PATH, LATEST_PNG_PATH);
if (shot.captured) {
  console.log(`\n[INFO] 리포트 스크린샷 생성: metrics/latest-report.png`);
} else {
  console.log(`\n[INFO] HTML 리포트 생성 완료: metrics/latest-report.html (스크린샷 생략: ${shot.reason})`);
}

if (mode === "save") {
  const stamp = current.measuredAt.replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const archiveName = `${stamp}-${slugify(label)}`;
  if (shot.captured) {
    copyFileSync(LATEST_PNG_PATH, join(SCREENSHOTS_DIR, `${archiveName}.png`));
    console.log(`[INFO] 스크린샷 이력 보관: metrics/screenshots/${archiveName}.png`);
  }
  writeFileSync(BASELINE_PATH, JSON.stringify(current, null, 2) + "\n");
  appendFileSync(HISTORY_PATH, JSON.stringify(current) + "\n");
  console.log(`[INFO] 기준선 저장 완료: metrics/baseline.json (label: "${label}")`);
}
