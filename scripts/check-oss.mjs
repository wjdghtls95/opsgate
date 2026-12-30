#!/usr/bin/env node
/**
 * Open-source publish guard (`pnpm check:oss`).
 * Scans repository files for secrets, private keys, real PII, local absolute home paths,
 * and forbidden files (.env, .sqlite, .pem, .key) before commit/push/CI.
 *
 * Inside a Git repository, scans the union of tracked files, non-ignored untracked files,
 * and staged files (so ignored local `.env` / `data/*.sqlite` can coexist during local dev,
 * while any force-staged `git add -f .env` is immediately blocked).
 * Outside Git (e.g. extracted tarball), falls back to walking the filesystem.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";

const ROOT = process.cwd();
const IGNORE_DIRS = new Set(["node_modules", "dist", ".git", "data", ".turbo", "coverage"]);
const FORBIDDEN_FILENAMES = [/^\.env($|\.(?!example$))/i, /\.sqlite(-wal|-shm)?$/i, /\.(pem|key|p12|pfx)$/i];

// Files intentionally containing synthetic test strings for PII/secret masking tests
const TEST_FIXTURE_ALLOWLIST = new Set([
  "apps/server/test/unit/common/masking.util.spec.ts",
  "apps/server/test/unit/modules/system/connector-check.service.spec.ts",
  "apps/server/test/integration/runs-workflow.spec.ts",
  "apps/server/test/integration/error-isolation.spec.ts",
  "apps/admin/src/constants/presets.ts",
  "scripts/check-oss.mjs",
]);

const SECRET_RULES = [
  { name: "Anthropic/OpenAI API key", re: /\bsk-(?:ant-|proj-|live-)?[a-zA-Z0-9_-]{18,}\b/g },
  { name: "GitHub token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{20,}\b/g },
  { name: "Slack token", re: /\bxox[baprs]-[a-zA-Z0-9-]{12,}\b/g },
  { name: "Notion token", re: /\b(?:ntn_|secret_)[a-zA-Z0-9]{20,}\b/g },
  { name: "AWS Access Key", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "Google API Key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: "Private Key block", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { name: "Local macOS/Linux/Windows home path", re: /(?:\/Users\/[a-zA-Z0-9._-]+\/|\/home\/[a-zA-Z0-9._-]+\/|C:\\Users\\[a-zA-Z0-9._-]+\\)/g },
  { name: "Korean mobile number", re: /\b01[016789]-\d{3,4}-\d{4}\b/g },
  { name: "Korean RRN pattern", re: /\b\d{6}-[1-4]\d{6}\b/g },
];

const EMAIL_RE = /\b[a-zA-Z0-9._%+-]+@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g;
const ALLOWED_EMAIL_DOMAINS = new Set(["example.com", "opsgate.local", "test.local", "localhost"]);

const findings = [];
let scannedFiles = 0;

function collectFilesFromGit() {
  if (!existsSync(join(ROOT, ".git"))) {
    return null;
  }

  try {
    const trackedAndUntracked = execFileSync("git", ["ls-files", "-z", "-co", "--exclude-standard"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });

    const staged = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });

    const paths = new Set();

    for (const raw of `${trackedAndUntracked}\0${staged}`.split("\0")) {
      const trimmed = raw.trim();

      if (trimmed) {
        paths.add(trimmed);
      }
    }

    return [...paths].sort();
  } catch {
    return null;
  }
}

function collectFilesByWalk(dir, acc = []) {
  for (const entry of readdirSync(dir)) {
    if (IGNORE_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);

    if (st.isDirectory()) {
      collectFilesByWalk(full, acc);
      continue;
    }

    acc.push(relative(ROOT, full));
  }

  return acc;
}

function scanFile(relPath) {
  const full = join(ROOT, relPath);

  if (!existsSync(full)) {
    return;
  }

  const st = statSync(full);

  if (!st.isFile()) {
    return;
  }

  const base = basename(full);

  for (const bad of FORBIDDEN_FILENAMES) {
    if (bad.test(base)) {
      findings.push({ file: relPath, line: 0, rule: `Forbidden file (${base})` });
    }
  }

  // Skip binary or very large files
  if (st.size > 512 * 1024) return;
  if (/\.(png|jpg|jpeg|gif|ico|woff2?|pdf|zip|lock|mp4|webm|svg)$/i.test(base)) return;

  scannedFiles += 1;

  if (TEST_FIXTURE_ALLOWLIST.has(relPath)) return;

  const text = readFileSync(full, "utf8");
  const lines = text.split("\n");

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];

    for (const rule of SECRET_RULES) {
      rule.re.lastIndex = 0;
      if (rule.re.test(line)) {
        findings.push({ file: relPath, line: idx + 1, rule: rule.name });
      }
    }

    EMAIL_RE.lastIndex = 0;
    let m;
    while ((m = EMAIL_RE.exec(line)) !== null) {
      const domain = m[1].toLowerCase();
      if (!ALLOWED_EMAIL_DOMAINS.has(domain)) {
        findings.push({ file: relPath, line: idx + 1, rule: `Non-placeholder email (@${domain})` });
      }
    }
  }
}

const gitFiles = collectFilesFromGit();
const scanMode = gitFiles ? "git" : "fs-walk";
const targetFiles = gitFiles ?? collectFilesByWalk(ROOT);

for (const relPath of targetFiles) {
  scanFile(relPath);
}

if (findings.length > 0) {
  console.error(
    `\n[check:oss] FAILED (${scanMode}) — ${findings.length} potential leak(s) found across ${scannedFiles} files:`,
  );
  for (const f of findings) {
    console.error(`  - ${f.file}${f.line ? `:${f.line}` : ""} :: ${f.rule}`);
  }
  process.exit(1);
}

console.log(`[check:oss] PASS (${scanMode}) — ${scannedFiles} files scanned, 0 leaks or forbidden files.`);
