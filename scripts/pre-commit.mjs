#!/usr/bin/env node
/**
 * Pre-commit verification gate (`.githooks/pre-commit`).
 * 1) Runs `pnpm check:oss` to block secrets, PII, local paths, and forbidden files.
 * 2) Runs ESLint only on staged `@opsgate/server` source/test files.
 * 3) Runs `vitest related --run` only for tests related to staged `@opsgate/server` files.
 * 4) Runs workspace `typecheck` when `packages/shared` or `apps/admin` files are staged.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();

function runStep(label, command, args, cwd = ROOT) {
  console.log(`[pre-commit] ${label}`);
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

function getStagedFiles() {
  const out = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });

  return out
    .split("\0")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && existsSync(join(ROOT, entry)));
}

// 1. Always enforce OSS leak guard first
runStep("OSS leak & forbidden file scan", "node", ["scripts/check-oss.mjs"]);

const stagedFiles = getStagedFiles();

if (stagedFiles.length === 0) {
  console.log("[pre-commit] No staged files to lint/test.");
  process.exit(0);
}

const serverLintTargets = stagedFiles
  .filter((file) => /^apps\/server\/(src|test)\/.*\.(ts|mts|js|mjs)$/.test(file))
  .map((file) => relative("apps/server", file));

const serverTestTargets = stagedFiles
  .filter((file) => /^apps\/server\/(src|test)\/.*\.ts$/.test(file))
  .map((file) => relative("apps/server", file));

const hasSharedChanges = stagedFiles.some((file) => file.startsWith("packages/shared/"));
const hasAdminChanges = stagedFiles.some((file) => file.startsWith("apps/admin/"));

// 2. Targeted ESLint on staged server files
if (serverLintTargets.length > 0) {
  runStep(`ESLint (${serverLintTargets.length} staged server file(s))`, "pnpm", [
    "--filter",
    "@opsgate/server",
    "exec",
    "eslint",
    ...serverLintTargets,
  ]);
}

// 3. Targeted Vitest related tests on staged server files
if (serverTestTargets.length > 0) {
  runStep(`Vitest related (${serverTestTargets.length} staged server file(s))`, "pnpm", [
    "--filter",
    "@opsgate/server",
    "exec",
    "vitest",
    "related",
    "--run",
    "--passWithNoTests",
    ...serverTestTargets,
  ]);
}

// 4. Fast typecheck if shared or admin changed
if (hasSharedChanges) {
  runStep("Typecheck (@opsgate/shared)", "pnpm", ["--filter", "@opsgate/shared", "typecheck"]);
}

if (hasAdminChanges) {
  runStep("Typecheck (@opsgate/admin)", "pnpm", ["--filter", "@opsgate/admin", "typecheck"]);
}

console.log("[pre-commit] PASS");
