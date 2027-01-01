**English** | [한국어](./README.ko.md)

# OpsGate

An open-source, self-hosted multi-agent operations & engineering control plane.
Plug in your API keys to turn messenger threads (Discord, etc.) into **Triage → Feasibility/Cost/Effort Analysis → Auto-Visualization (Charts & Mermaid) → Hash-Bound 1-Click Approval Gate → Simultaneous Notion & Jira Publishing** — or run immediately in **zero-key local Mock mode**.

![OpsGate Live Walkthrough (Mock Mode)](./docs/assets/opsgate-demo.gif)

> Full HD walkthrough video: [docs/assets/opsgate-demo.mp4](./docs/assets/opsgate-demo.mp4)

---

## Core Features (v0.1)

- **Modular NestJS (TypeScript strict) Backend**: 8 feature modules (`system`, `auth`/`users`, `projects`, `runs`, `outbox`, `webhooks`, `errors`, `agents`) + 7 domain SQLite repositories (`node:sqlite`, WAL mode, foreign keys ON).
- **Multi-Project Isolation**: Isolate runs, approval ledgers, outbox jobs, and error logs by `projectId` inside a single OpsGate instance.
- **Bootstrap Owner + RBAC**: Creates 1 initial `owner` on first boot; manage users, roles (`owner` / `approver` / `viewer`), user deletion (with immediate session revocation), and owner password rotation inside the Admin UI.
- **8-Layer Security Hardening**:
  - Node `scrypt` password hashing, `HttpOnly` SHA-256 DB session cookies, global `RolesGuard` (`APP_GUARD`)
  - Login brute-force protection (`429`) with bounded 10,000-bucket memory eviction (auto-relaxed in `development`, strictly enforced in `test` and `production`)
  - 256 KB body limit (`413`), hardened HTTP headers (`CSP`, `X-Frame-Options: DENY`, `nosniff`), SSRF private-IP/loopback blocking
  - Discord Ed25519 signature verification + 5-minute replay protection
  - Automatic PII & secret masking before LLM calls and internal error logging
- **External vs. Internal Error Isolation**: External responses return only clean `404`/`500` + `traceId` (zero SQL/stack/secret leaks); internal `error_logs` store layer, exception name, masked cause, and stack trace for `owner`/`approver` diagnostics.
- **Pluggable `.env` Adapters (Live / Mock Auto-Switch)**:
  - **LLM**: Anthropic API (`ANTHROPIC_API_KEY`), OpenAI (`OPENAI_API_KEY`), Gemini (`GEMINI_API_KEY`), Ollama (`OLLAMA_BASE_URL`), or local Claude CLI (`OPSGATE_LLM_PROVIDER=claude-cli`, `--tools ""` sandboxed)
  - **Messenger / Docs / Tracker**: Discord, Notion, Jira — leave any key empty to run smoothly with built-in Mock adapters.
- **Open-Source Leak Guard & Native Git Hooks**: `pnpm check:oss` scans tracked, non-ignored untracked, and force-staged files; `.githooks/` enforces `check:oss`, staged ESLint, `vitest related`, and Conventional Commits with zero external hook dependencies.
- **Automated Performance Benchmarks (`pnpm metrics:check` / `pnpm metrics:save`)**: Measures real NestJS HTTP latency (`p50`/`p95`/`RPS`), unit/integration test durations, and bundle size against baseline and renders a 2x PNG report ([metrics/latest-report.png](./metrics/latest-report.png)).

---

## Quick Start

### Option 1: Docker Compose (Recommended for Self-Hosting)

```bash
docker compose up -d --build
docker compose logs opsgate   # copy the one-time 32-char Setup Code printed on first boot
```

- Open `http://localhost:3400` and create the initial `owner` account using the one-time Setup Code from `docker compose logs opsgate`.
- Works immediately with zero `.env` in Mock mode; copy `.env.example` to `.env` to enable live LLM/Discord/Notion/Jira integrations.
- **LLM inside Docker**: The `claude` CLI is not bundled in the container image, so `OPSGATE_LLM_PROVIDER=claude-cli` falls back to local rules inside Docker. Set an API key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `GEMINI_API_KEY`) or point Ollama at the host using `OLLAMA_BASE_URL=http://host.docker.internal:11434` (`extra_hosts` is pre-configured for Linux).
- **Data persistence, migration & backup**: SQLite (WAL mode) and auto-synced `guardrails/*.md` live in the `opsgate_data` volume (`/app/data`). Existing local `apps/server/data/opsgate.sqlite` files are not copied automatically — migrate or back up cleanly without losing WAL pages:
  ```bash
  # Migrate an existing local SQLite DB into the Docker volume
  # (Stop local `pnpm dev` first so SQLite WAL is flushed, then stop the container)
  docker compose stop opsgate
  docker run --rm -v opsgate_data:/data -v "$(pwd)/apps/server/data:/src:ro" alpine sh -c 'cp /src/opsgate.sqlite* /data/ && chown 1000:1000 /data/opsgate.sqlite*'
  docker compose start opsgate

  # Online WAL-safe backup from the running container using SQLite VACUUM INTO
  docker compose exec opsgate node --no-warnings -e "const { DatabaseSync } = require('node:sqlite'); new DatabaseSync('/app/data/opsgate.sqlite').exec(\"VACUUM INTO '/app/data/backup.sqlite'\")"
  docker compose cp opsgate:/app/data/backup.sqlite ./opsgate-backup.sqlite
  docker compose exec opsgate rm -f /app/data/backup.sqlite
  ```
- Bound to `127.0.0.1:3400` by default (`OPSGATE_BIND_IP`). Put Caddy, Nginx, or Cloudflare Tunnel in front for HTTPS. (On a private HTTP-only LAN/Safari setup without HTTPS, explicitly set `OPSGATE_COOKIE_SECURE=false` in `.env`.)

### Option 2: Local Node.js Development

```bash
pnpm install
cp .env.example .env   # optional — works without .env in local Mock mode
pnpm dev
```

- **Admin UI**: `http://localhost:5173` (served from `http://localhost:3400` after `pnpm build`)
- **API Server**: `http://127.0.0.1:3400` (binds to `127.0.0.1` by default in `development`; set `OPSGATE_HOST` if needed)
- **Swagger / OpenAPI Docs** (dev only, automatically disabled in `production`): `http://localhost:3400/api-docs`
- **First-Run Owner Setup (zero default password in `.env`)**:
  - On first launch with an empty DB, open the Admin UI to create the single initial `owner` account (`POST /api/auth/setup`).
  - In `NODE_ENV=production` (or from any non-loopback / reverse-proxied request), enter the **one-time 32-char Setup Code** printed once to the server console. Once the first `owner` is created, the setup endpoint is permanently locked (`409`).
  - Always run with `NODE_ENV=production` when exposing OpsGate externally or behind a reverse proxy/tunnel.

---

## Pluggable `.env` Configuration

> Step-by-step API key issuance & setup guide (LLM, Discord, Notion, Jira, Telegram roadmap): **[docs/setup-integrations.md](./docs/setup-integrations.md)** ([한국어](./docs/setup-integrations.ko.md))

Only fill in the integrations you want to switch from `mock` to `live`:

| Integration | Environment Variables | Notes |
|---|---|---|
| **LLM** | `OPSGATE_LLM_PROVIDER` (`auto` \| `anthropic` \| `claude-cli` \| `openai` \| `gemini` \| `ollama` \| `mock`) | Set any of `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OLLAMA_BASE_URL`, or use `claude-cli` (personal local machine only) |
| **Discord** | `DISCORD_BOT_TOKEN`, `DISCORD_PUBLIC_KEY`, `DISCORD_DEFAULT_CHANNEL_ID` | Ed25519 + 5m replay verification on `POST /webhooks/discord` |
| **Notion** | `NOTION_API_KEY`, `NOTION_DATABASE_ID` | Connect your Notion Integration to the target Notion database |
| **Jira** | `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_PROJECT_KEY` | Creates Task tickets per action item with Notion backlink |

---

## Commands

```bash
pnpm check:all      # Run full gate: check:oss + build + typecheck + lint + test
pnpm build          # Production build for shared, server (NestJS), and admin (Vite)
pnpm typecheck      # Workspace-wide TypeScript strict check
pnpm lint           # Workspace-wide lint (ESLint + tsc)
pnpm test           # Unit + integration + security + OpenAPI contract tests
pnpm test:unit      # Fast pure unit tests only
pnpm test:int       # NestJS integration, RBAC, security & OpenAPI tests
pnpm check:oss      # Scan Git-tracked & staged files for secrets, PII, local paths, forbidden files
pnpm metrics:check -- --label "description"  # Compare API/test/bundle metrics vs baseline + PNG report
pnpm metrics:save  -- --label "description"  # Save new baseline + archive PNG report
```

### Local SQLite Database Access

The local SQLite database lives at `apps/server/data/opsgate.sqlite` (WAL mode):

```bash
sqlite3 apps/server/data/opsgate.sqlite ".tables"
```

You can also open `apps/server/data/opsgate.sqlite` directly in TablePlus, DBeaver, DB Browser for SQLite, or VS Code SQLite Viewer. (Passwords are stored as salted `scrypt` hashes — use the Admin UI's **Users & RBAC** tab to change the owner password or manage accounts.)

---

## Project Structure

- `packages/shared`: Domain-split Zod schemas & types shared between server and admin
- `apps/server`: NestJS API (`bootstrap/`, `common/`, `config/`, `database/`, `integrations/`, `modules/`, `bench/`) and mirrored tests (`test/unit/`, `test/integration/`, `test/helpers/`)
- `apps/admin`: Modular Vite + React console (`api/`, `components/`, `constants/`, `pages/`, `utils/`)
- `scripts/` & `.githooks/`: 0-dependency OSS leak scanner, metrics benchmarker, pre-commit & commit-msg hooks
- `docs/`: Demo walkthrough assets (`docs/assets/`) and OSS release checklist (`docs/oss-release-checklist.md`)
