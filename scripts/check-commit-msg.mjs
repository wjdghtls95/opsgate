#!/usr/bin/env node
/**
 * Commit message guard (`.githooks/commit-msg`).
 * Enforces Conventional Commits format: `<type>(<optional-scope>): <subject>`.
 */
import { readFileSync } from "node:fs";

const messageFile = process.argv[2];

if (!messageFile) {
  console.error("[commit-msg] Missing commit message file path.");
  process.exit(1);
}

const raw = readFileSync(messageFile, "utf8");
const subject = raw
  .split("\n")
  .map((line) => line.trim())
  .find((line) => line.length > 0 && !line.startsWith("#"));

if (!subject) {
  console.error("[commit-msg] 커밋 메시지가 비어 있습니다.");
  process.exit(1);
}

const AUTO_ALLOWED_PATTERN = /^(Merge |Revert "|fixup! |squash! |amend! )/;

if (AUTO_ALLOWED_PATTERN.test(subject)) {
  process.exit(0);
}

const CONVENTIONAL_PATTERN =
  /^(feat|fix|refactor|docs|test|chore|ci|perf|build|style|revert)(\([a-z0-9/_-]+\))?!?: .{1,100}$/;

if (!CONVENTIONAL_PATTERN.test(subject)) {
  console.error("\n[commit-msg] 커밋 메시지 형식이 Conventional Commits 규칙과 다릅니다.");
  console.error(`  입력값: "${subject}"`);
  console.error("  허용 형식: <type>(<선택 scope>): <1~100자 요약>");
  console.error("  허용 type: feat | fix | refactor | docs | test | chore | ci | perf | build | style | revert");
  console.error('  예시: "feat(llm): add local Claude CLI provider fallback"\n');
  process.exit(1);
}
