**English** | [한국어](./setup-integrations.ko.md)

# OpsGate Integration Setup Guide

OpsGate works out of the box in **local Mock mode** with zero keys.
Whenever you fill in a service's variables in your root `.env` file and restart the server, that connector automatically switches from `mock` to `live`.

After saving `.env`, verify every integration in one click:
- **Admin UI**: click **Test Connection** on any connector card (`http://localhost:5173`)
- **Swagger UI** (dev only): `GET /api/connectors?target=all` (`http://localhost:3400/api-docs`)

---

## 1. LLM Providers (AI Analysis)

Set `OPSGATE_LLM_PROVIDER` in `.env` (`auto` | `anthropic` | `claude-cli` | `openai` | `gemini` | `ollama` | `mock`):

| Provider | Required `.env` Variables | Where to Get Credentials | Notes |
|---|---|---|---|
| **Claude CLI (Local Subscription)** | `OPSGATE_LLM_PROVIDER=claude-cli`<br/>`CLAUDE_CLI_MODEL=sonnet` | Install & log in with `claude` CLI locally | Zero extra API credit cost. Personal local machine only (not for multi-user server deploys). Sandboxed with `--tools ""`. |
| **Anthropic API** | `ANTHROPIC_API_KEY`<br/>`ANTHROPIC_MODEL=claude-sonnet-5-6` | [Anthropic Console → API Keys](https://console.anthropic.com/settings/keys) | Recommended for Docker/cloud servers. Requires prepaid API credits. |
| **OpenAI** | `OPENAI_API_KEY`<br/>`OPENAI_MODEL=gpt-4o-mini` | [OpenAI Platform → API Keys](https://platform.openai.com/api-keys) | Also supports OpenAI-compatible endpoints via `OPENAI_BASE_URL`. |
| **Google Gemini** | `GEMINI_API_KEY`<br/>`GEMINI_MODEL=gemini-2.5-flash` | [Google AI Studio → API Keys](https://aistudio.google.com/apikey) | Free tier available for light testing. |
| **Ollama (Local)** | `OLLAMA_BASE_URL=http://127.0.0.1:11434`<br/>`OLLAMA_MODEL=llama3.2` | [ollama.com](https://ollama.com) | 100% offline local LLM inference. |

> All user inputs (thread title, messages, and chart labels) are automatically masked for phone numbers, emails, resident IDs, and API keys before leaving OpsGate.

---

## 2. Discord (Messenger · 1-Click Approval · Notifications)

Discord works in two directions:
- **Outbound (OpsGate → Discord)**: works immediately from localhost with no tunnel required.
- **Inbound (Discord Button Click → OpsGate `POST /webhooks/discord`)**: requires a public HTTPS URL (e.g., Cloudflare Tunnel locally, or your deployed server domain).

### Step-by-Step Setup

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. Go to **General Information**:
   - Copy **APPLICATION ID** → `DISCORD_APPLICATION_ID`
   - Copy **PUBLIC KEY** → `DISCORD_PUBLIC_KEY` *(required — without this, `/webhooks/discord` fails closed with `503`)*
3. Go to **Bot**:
   - Click **Reset Token** and copy it → `DISCORD_BOT_TOKEN`
4. Invite the bot to your server via **OAuth2 → URL Generator**:
   - Scopes: check **`bot`**
   - Bot Permissions: check **`Send Messages`**, **`Embed Links`**, **`Read Message History`**
   - Open the generated invite URL and add the bot to your Discord server.
5. Get your target channel ID (we recommend creating a dedicated `#opsgate` channel):
   - In Discord: **User Settings → Advanced → Developer Mode ON**
   - Right-click `#opsgate` → **Copy Channel ID** → `DISCORD_DEFAULT_CHANNEL_ID` *(must be a 17–20 digit numeric Snowflake)*
6. *(Optional — Recommended for shared channels)* Restrict who can click `[Approve] / [Hold] / [Reject]` buttons:
   - Right-click each approver's Discord profile → **Copy User ID**
   - Set comma-separated IDs in `DISCORD_APPROVER_IDS=111111111111111111,222222222222222222`
7. *(Only needed for clicking approval buttons inside Discord)* In **General Information → Interactions Endpoint URL**, set:
   - `https://<your-public-https-domain>/webhooks/discord`
   - Discord sends a signed `PING` (`type: 1`); OpsGate verifies the Ed25519 signature + 5-minute replay window and replies `{ "type": 1 }`.

   - **Discord Approver Allowlist (Fail-Closed Required)**: You must set `DISCORD_APPROVER_IDS` (comma-separated Discord user IDs) to allow button approvals. When left empty, signed `PING` checks still succeed, but button approvals are rejected by default. In self-approval blocking mode (`OPSGATE_ALLOW_SELF_APPROVAL=false`), also link each approver's Discord user ID in Admin → **Users & RBAC**.

---

## 3. Notion (Summary Reports & Visuals)

Notion is **outbound-only** — no public server or webhook is required.

### Step-by-Step Setup

1. Open [Notion Integrations](https://www.notion.so/profile/integrations) and click **New integration**.
2. Name it (e.g., `OpsGate`), choose your workspace, select **Internal**, and click **Save**.
3. Copy the **Internal Integration Secret** (`ntn_...`) → `NOTION_API_KEY`.
4. In Notion, create (or open) a **Database (Full page)** where OpsGate will save reports (e.g., `OpsGate Reports`).
5. **⚠️ Mandatory Step — Connect the integration to the database**:
   - Open the database page → click **`...`** (top-right) → **Connections** → select **`OpsGate`** → **Confirm**.
   - Without this step, Notion returns `401` or `404`.
6. Copy the **32-character Database ID** from the database URL:
   - `https://www.notion.so/<workspace>/<32_CHAR_DATABASE_ID>?v=...`
   - Paste it into `NOTION_DATABASE_ID`.

> **Localized Title Columns Supported Automatically**: OpsGate inspects the database schema (`type === "title"`) automatically, so non-English title columns (such as Korean `제목` / `이름` / `작업명` or English `Name`) work without manual mapping. If you rename the title column later, OpsGate refreshes its cache automatically on the next publish.

---

## 4. Jira (Action Item Tickets)

Jira is **outbound-only** and optional (leave empty to stay in Mock mode).

### Step-by-Step Setup

1. Open [Atlassian Security → API Tokens](https://id.atlassian.com/manage-profile/security/api-tokens) and click **Create API token**.
2. Copy the generated token → `JIRA_API_TOKEN`.
3. Fill in the remaining 3 fields in `.env`:
   - `JIRA_BASE_URL`: Your Jira site origin only (e.g., `https://myteam.atlassian.net`, without `/jira/...`)
   - `JIRA_EMAIL`: Email address of the Atlassian account that created the token
   - `JIRA_PROJECT_KEY`: Uppercase project key prefix (e.g., `OPS` if your issues look like `OPS-12`)

> OpsGate saves each created Jira ticket to SQLite immediately as it succeeds. If a multi-ticket publish fails midway (e.g., `503` on ticket #2), Outbox retry skips already-checkpointed tickets and resumes from the remaining action items only. *(Note: if Jira creates a ticket and the HTTP response itself is lost in transit before reaching OpsGate, a retry can still create a duplicate due to Jira's non-idempotent POST endpoint.)*

---

## 5. Telegram (Roadmap — v0.2)

> **Current Status**: OpsGate v0.1 ships with **Discord** as the built-in live messenger adapter. The core inbound approval layer (`InboundApprovalService`) is already messenger-agnostic, and the **Telegram adapter is planned for v0.2**.

You can prepare a Telegram bot token ahead of time via **`@BotFather`**:
1. Open Telegram and message **`@BotFather`**.
2. Send `/newbot`, choose a display name and username ending in `bot` (e.g., `my_opsgate_bot`).
3. Save the HTTP API token securely for v0.2 (do not commit it to Git).
4. Once v0.2 lands, OpsGate will support `POST /webhooks/telegram` (verified with `X-Telegram-Bot-Api-Secret-Token`) and inline approval keyboards.

---

## 6. Multi-Project Routing Overrides

`.env` holds your **authentication tokens** and **global default targets**.
Inside the Admin UI (**`+ Connect New Project`**), an `owner` can register multiple projects with per-project overrides:
- **Discord Channel ID** (17–20 digit Snowflake)
- **Notion Database ID** (32-char hex or UUID)
- **Jira Project Key** (e.g., `PAY`, `BILL`, `CS`)

When a run is executed under a specific project, OpsGate routes notifications, Notion reports, and Jira tickets to **that project's configured targets first**, and falls back to `.env` defaults only for fields left blank.
