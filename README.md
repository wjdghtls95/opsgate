**English** | [한국어](./README.ko.md)

# OpsGate

Self-hosted operations control plane built with NestJS, React, and Node SQLite.
Submit thread conversations via `POST /api/runs/ingest` or the Admin console to run **Triage -> Rule/LLM Analysis (reference pricing table) -> Chart/Mermaid Generation -> Mandatory 1-Click Human Approval Gate -> Notion & Jira Publishing** — or test locally in zero-key Mock mode.

![OpsGate Walkthrough (Mock Mode)](./docs/assets/opsgate-demo.gif)

> Full walkthrough video: [docs/assets/opsgate-demo.mp4](./docs/assets/opsgate-demo.mp4)

---

## Architecture & Capabilities

- **Modular NestJS Backend**: Feature modules (`system`, `auth`/`users`, `projects`, `runs`, `guardrails`, `outbox`, `webhooks`, `errors`, `agents`) backed by Node built-in `node:sqlite` (WAL mode, sequential `PRAGMA user_version` migrations with pre-migration `VACUUM INTO` backups).
- **Multi-Project Isolation**: Isolates runs, approval ledgers, guardrails, outbox jobs, and error logs by `projectId` inside a single instance.
- **Role-Based Access Control**: First-run web setup creates 1 initial `owner` without default passwords in `.env`; manage `owner`, `approver`, `developer`, and `viewer` accounts with immediate session revocation.
- **Security Controls**:
  - Node `scrypt` password hashing, `HttpOnly` SHA-256 DB session cookies (`Secure` by default in `production`), global `RolesGuard`
  - Login rate limiting (`429`) with bounded 10,000-bucket memory eviction
  - 256 KB JSON body limit (`413`), security headers (`CSP`, `X-Frame-Options: DENY`, `nosniff`), SSRF private-IP/loopback blocking
  - Discord Ed25519 signature verification + 5-minute replay guard + fail-closed `DISCORD_APPROVER_IDS` allowlist
  - Automatic PII and secret masking on titles, messages, LLM prompts, external publishes, and internal error logs
- **Error Isolation**: Public responses return `404`/`500` + `traceId` without SQL/stack/secret leaks; internal `error_logs` retain masked diagnostics for `owner`/`approver`.
- **Resilient Publishing**: Hash-bound approvals (including `risks` and resolved targets), per-ticket Jira checkpoints, graceful shutdown drain, crash-safe `inFlightStep` detection, and manual checkpoint recovery (`POST /api/runs/:id/publish-checkpoint`).
- **Prevention Guardrails Loop**: Record post-incident resolutions (`owner`/`developer`), activate human-approved rules (`owner`), inject as data-only context, and auto-sync local `.gitignore`d markdown snapshots (`data/guardrails/<slug>.md`).
- **Pluggable `.env` Adapters**:
  - **LLM**: Anthropic API (`ANTHROPIC_API_KEY`), OpenAI (`OPENAI_API_KEY`), Gemini (`GEMINI_API_KEY`), Ollama (`OLLAMA_BASE_URL`), or local Claude CLI (`OPSGATE_LLM_PROVIDER=claude-cli`, `--tools ""`)
  - **Messenger / Docs / Tracker**: Discord (outbound notifications + interactive button webhook on `POST /webhooks/discord`), Notion, Jira — unset connectors run in Mock mode.
- **Leak Scanner & Benchmarks**: `pnpm check:oss` scans tracked, non-ignored untracked, and staged files; `pnpm metrics:check` tracks API latency, test duration, and bundle size ([metrics/latest-report.png](./metrics/latest-report.png)).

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
| **Alert Webhook** | `OPSGATE_ALERT_WEBHOOK_SECRET` | Receives Alertmanager v4 & generic/infra-cost JSON at `POST /webhooks/alerts` (Fail-Closed: 503 if unset, Bearer / HMAC-SHA256 + dedupe) |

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
