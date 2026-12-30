#!/usr/bin/env node
/**
 * Registers `.githooks` as Git's core.hooksPath on `pnpm install` (`prepare`).
 * Safely no-ops outside a Git checkout (e.g. Docker builds or extracted tarballs).
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const GIT_DIR = join(ROOT, ".git");
const HOOKS_DIR = join(ROOT, ".githooks");

if (!existsSync(GIT_DIR) || !existsSync(HOOKS_DIR)) {
  process.exit(0);
}

try {
  execFileSync("git", ["config", "core.hooksPath", ".githooks"], {
    cwd: ROOT,
    stdio: "ignore",
  });

  for (const file of readdirSync(HOOKS_DIR)) {
    chmodSync(join(HOOKS_DIR, file), 0o755);
  }
} catch {
  // Never break `pnpm install` in restricted environments
}
