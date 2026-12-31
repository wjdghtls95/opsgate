[English](./setup-integrations.md) | **한국어**

# OpsGate 외부 연동 키 발급 & 설정 가이드

OpsGate는 API 키가 하나도 없어도 **로컬 Mock 모드**로 즉시 전체 흐름을 실행할 수 있습니다.
루트 `.env` 파일에 원하는 서비스의 키를 채우고 서버를 재시작하면 해당 커넥터만 자동으로 `mock` → `live`로 전환됩니다.

`.env` 저장 후 연결 상태는 한 번에 확인할 수 있습니다:
- **어드민 UI**: 각 커넥터 카드의 **연결 테스트** 버튼 클릭 (`http://localhost:5173`)
- **Swagger UI** (개발 환경 전용): `GET /api/connectors?target=all` 실행 (`http://localhost:3400/api-docs`)

---

## 1. LLM 제공자 (AI 분석)

`.env`의 `OPSGATE_LLM_PROVIDER`로 사용할 AI를 선택합니다 (`auto` | `anthropic` | `claude-cli` | `openai` | `gemini` | `ollama` | `mock`):

| 제공자 | 필요한 `.env` 변수 | 발급 위치 | 참고 |
|---|---|---|---|
| **Claude CLI (로컬 구독)** | `OPSGATE_LLM_PROVIDER=claude-cli`<br/>`CLAUDE_CLI_MODEL=sonnet` | 로컬에 `claude` CLI 설치 후 로그인 | 별도 API 크레딧 소모 없음. 개인 로컬 전용(다중 사용자 서버 배포 비권장). `--tools ""` 격리 적용. |
| **Anthropic API** | `ANTHROPIC_API_KEY`<br/>`ANTHROPIC_MODEL=claude-sonnet-5-6` | [Anthropic Console → API Keys](https://console.anthropic.com/settings/keys) | Docker·클라우드 서버 배포 표준. API 크레딧 충전 필요. |
| **OpenAI** | `OPENAI_API_KEY`<br/>`OPENAI_MODEL=gpt-4o-mini` | [OpenAI Platform → API Keys](https://platform.openai.com/api-keys) | `OPENAI_BASE_URL`로 OpenAI 호환 서버 연결 가능. |
| **Google Gemini** | `GEMINI_API_KEY`<br/>`GEMINI_MODEL=gemini-2.5-flash` | [Google AI Studio → API Keys](https://aistudio.google.com/apikey) | 소규모 테스트용 무료 티어 제공. |
| **Ollama (로컬)** | `OLLAMA_BASE_URL=http://127.0.0.1:11434`<br/>`OLLAMA_MODEL=llama3.2` | [ollama.com](https://ollama.com) | 100% 오프라인 로컬 LLM 실행. |

> 모든 사용자 입력(스레드 제목·본문·차트 라벨)은 외부 LLM이나 차트 서비스로 나가기 전에 전화번호·이메일·주민번호·API 키가 자동으로 마스킹됩니다.

---

## 2. Discord (메신저 · 1클릭 승인 · 결과 회신)

Discord는 두 방향으로 동작합니다:
- **발송 (OpsGate → Discord)**: 별도 터널·서버 없이 로컬 PC에서도 즉시 발송됩니다.
- **수신 (Discord 버튼 클릭 → OpsGate `POST /webhooks/discord`)**: Discord 본사가 호출할 공개 HTTPS 주소가 필요합니다 (로컬 테스트는 Cloudflare Tunnel, 운영은 배포 서버 도메인 사용).

### 단계별 설정 방법

1. [Discord Developer Portal](https://discord.com/developers/applications) 접속 → **New Application** 생성
2. 왼쪽 **General Information** 탭:
   - **APPLICATION ID** 복사 → `DISCORD_APPLICATION_ID`
   - **PUBLIC KEY** 복사 → `DISCORD_PUBLIC_KEY` *(필수 — 비어 있으면 보안상 `/webhooks/discord`가 `503`으로 차단됨)*
3. 왼쪽 **Bot** 탭:
   - **Reset Token** 클릭 후 토큰 복사 → `DISCORD_BOT_TOKEN`
4. 왼쪽 **OAuth2 → URL Generator**에서 내 서버로 봇 초대:
   - Scopes: **`bot`** 체크
   - Bot Permissions: **`Send Messages`**, **`Embed Links`**, **`Read Message History`** 체크
   - 하단에 생성된 URL로 접속해 내 Discord 서버에 봇 초대
5. 알림을 받을 채널 ID 복사 *(기존 채팅과 섞이지 않게 `#opsgate` 전용 채널 생성 권장)*:
   - Discord 앱 → **설정 → 고급 → 개발자 모드 ON**
   - `#opsgate` 채널 우클릭 → **채널 ID 복사** → `DISCORD_DEFAULT_CHANNEL_ID` *(17~20자리 숫자 Snowflake)*
6. *(선택 — CS·운영진·개발자가 같은 채널을 쓸 때 권장)* 승인 버튼 클릭 허용자 제한:
   - 승인 권한을 줄 사용자 프로필 우클릭 → **사용자 ID 복사**
   - 쉼표로 구분해 입력: `DISCORD_APPROVER_IDS=111111111111111111,222222222222222222`
7. *(Discord 안에서 버튼 클릭까지 받을 때만)* **General Information → Interactions Endpoint URL**에 아래 주소 등록:
   - `https://<공개-HTTPS-도메인>/webhooks/discord`
   - Discord가 보내는 서명된 `PING`(`type: 1`)에 대해 OpsGate가 Ed25519 서명·5분 리플레이 검증 후 `{ "type": 1 }`로 응답합니다.

   - **Discord 버튼 승인자 목록(Fail-Closed 필수)**: `DISCORD_APPROVER_IDS`에 승인을 허용할 Discord 사용자 ID(쉼표 구분)를 반드시 입력해야 합니다. 비워두면 웹훅 `PING` 검증은 동작하지만 승인 버튼 클릭은 보안상 거부됩니다. 자기 승인 차단 모드(`OPSGATE_ALLOW_SELF_APPROVAL=false`)에서는 어드민 **계정·권한 관리**에서 해당 사용자의 Discord ID도 연결해 주세요.

---

## 3. Notion (요약 리포트 · 차트/다이어그램 문서화)

Notion은 **단방향(발송 전용)**이라 별도 중간 서버나 터널이 전혀 필요 없습니다.

### 단계별 설정 방법

1. [Notion API 통합 페이지](https://www.notion.so/profile/integrations) 접속 → **새 API 통합 만들기(New integration)** 클릭
2. 이름(예: `OpsGate`) 입력 · 워크스페이스 선택 · 유형 **프라이빗(Internal)** → **저장**
3. **프라이빗 API 통합 시크릿(`ntn_...`)** 복사 → `NOTION_API_KEY`
4. Notion에서 리포트를 쌓을 **데이터베이스 - 전체 페이지** 생성 *(예: `OpsGate 리포트`)*
5. **⚠️ 필수 단계 — DB 페이지에 통합 연결**:
   - 해당 데이터베이스 페이지 오른쪽 상단 **`...`** → **연결(Connections)** → 방금 만든 **`OpsGate`** 선택 → **확인**
   - 이 단계를 누락하면 Notion API에서 `401` 또는 `404` 오류가 발생합니다.
6. 브라우저 주소창에서 **32자리 Database ID** 복사:
   - `https://www.notion.so/<워크스페이스>/<여기_32자리_ID>?v=...`
   - `?v=` 앞 32자리 문자열을 `NOTION_DATABASE_ID`에 입력

> **한국어 제목 컬럼 자동 감지 지원**: OpsGate는 대상 DB 스키마에서 `type === "title"` 컬럼(`제목`, `이름`, `작업명`, `Name` 등)을 자동으로 찾아 사용합니다. 나중에 DB의 제목 컬럼 이름을 바꿔도 다음 발행 시 캐시를 자동 갱신해 정상 발행합니다.

---

## 4. Jira (액션 아이템 티켓 발행)

Jira는 **단방향(발송 전용)**이며 선택 항목입니다(안 쓰시면 비워두면 Mock 유지).

### 단계별 설정 방법

1. [Atlassian 보안 → API 토큰](https://id.atlassian.com/manage-profile/security/api-tokens) 접속 → **Create API token** 클릭
2. 생성된 토큰 복사 → `JIRA_API_TOKEN`
3. 나머지 3개 값 입력:
   - `JIRA_BASE_URL`: 본인 Jira 도메인만 입력 (예: `https://myteam.atlassian.net` — 뒤에 `/jira/...` 제외)
   - `JIRA_EMAIL`: 토큰을 발급한 Atlassian 계정 이메일
   - `JIRA_PROJECT_KEY`: 이슈를 생성할 프로젝트 키 대문자 (예: 이슈 번호 `OPS-12`의 `OPS`)

> OpsGate는 티켓 1건이 생성될 때마다 즉시 DB에 체크포인트를 저장합니다. 여러 티켓 발행 중 2번째에서 일시 장애(`503`)가 나더라도 Outbox 재시도 시 이미 저장된 티켓은 건너뛰고 남은 항목만 이어서 생성합니다. *(단, 외부 서버가 티켓을 만든 직후 네트워크 응답만 유실된 극단적 경우는 Jira API 특성상 중복이 생길 수 있습니다.)*

---

## 5. Telegram (로드맵 — v0.2 예정)

> **현재 지원 상태**: OpsGate v0.1은 **Discord**가 기본 내장 메신저 어댑터입니다. 인바운드 승인 코어(`InboundApprovalService`)는 이미 메신저 비의존으로 분리되어 있으며, **Telegram 어댑터는 v0.2에 추가될 예정**입니다.

v0.2 대비로 Telegram 봇 토큰을 미리 만들어 두려면 **`@BotFather`**를 사용합니다:
1. Telegram에서 **`@BotFather`** 검색 후 대화 시작
2. `/newbot` 입력 → 봇 표시 이름과 `bot`으로 끝나는 아이디(예: `my_opsgate_bot`) 설정
3. 발급된 HTTP API 토큰을 안전하게 보관 *(Git에 절대 커밋 금지)*
4. v0.2 적용 시 `POST /webhooks/telegram`(`X-Telegram-Bot-Api-Secret-Token` 검증)과 인라인 승인 버튼이 지원될 예정입니다.

---

## 6. 프로젝트별 대상 채널·DB·Jira 분리 연동

`.env`에는 **인증 키(토큰)**와 **전역 기본 대상**을 두고, 어드민 UI 상단의 **`+ 새 프로젝트 연결`**에서 프로젝트마다 아래 대상을 따로 지정할 수 있습니다:
- **Discord 채널 ID** (17~20자리 Snowflake)
- **Notion Database ID** (32자리 16진수 또는 UUID)
- **Jira 프로젝트 키** (예: `PAY`, `BILL`, `CS`)

어드민에서 특정 프로젝트를 선택해 실행·승인하면 **해당 프로젝트에 지정된 Discord 채널·Notion DB·Jira 프로젝트로 바로 발행**되며, 비워 둔 항목만 `.env` 기본값으로 폴백됩니다.
