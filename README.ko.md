[English](./README.md) | **한국어**

# OpsGate

NestJS, React, Node SQLite 기반 셀프호스팅 운영 관제 도구입니다.
어드민 콘솔 또는 `POST /api/runs/ingest` API로 스레드 대화를 전달하면 **분류 -> 요약·기준 단가 추정 -> 차트/다이어그램 생성 -> 필수 1클릭 사람 승인 -> Notion & Jira 발행** 흐름을 처리합니다. 외부 API 키 없이 로컬 Mock 모드로도 실행할 수 있습니다.

![OpsGate 실행 데모 (Mock 모드)](./docs/assets/opsgate-demo.gif)

> 전체 실행 영상: [docs/assets/opsgate-demo.mp4](./docs/assets/opsgate-demo.mp4)

---

## 주요 구성

- **모듈형 NestJS 백엔드**: 도메인별 모듈(`system`, `auth`/`users`, `projects`, `runs`, `guardrails`, `outbox`, `webhooks`, `errors`, `agents`)과 Node 내장 `node:sqlite`(WAL 모드, `PRAGMA user_version` 순차 마이그레이션 및 사전 `VACUUM INTO` 백업)
- **프로젝트 단위 격리**: 단일 인스턴스에서 여러 프로젝트의 실행 원장, 재발 방지 규칙, Outbox, 에러 로그를 `projectId` 단위로 분리 관리
- **권한 관리 (RBAC)**: `.env` 기본 비밀번호 없이 최초 웹 설정으로 `owner` 1명 생성 후 `owner` / `approver` / `developer` / `viewer` 계정 관리 및 즉시 세션 만료 지원
- **보안 설정**:
  - Node `scrypt` 비밀번호 해시, `HttpOnly` SHA-256 DB 세션 쿠키(`production` 기본 `Secure`), 전역 `RolesGuard`
  - 로그인 시도 제한(`429`, 최대 10,000 버킷 상한)
  - 256KB 요청 본문 제한(`413`), 보안 응답 헤더(`CSP`, `X-Frame-Options: DENY`, `nosniff`), SSRF 내부망 차단
  - Discord Ed25519 서명 검증 + 5분 리플레이 차단 + `DISCORD_APPROVER_IDS` 승인자 제한
  - 제목·대화·LLM 프롬프트·외부 발행·내부 에러 로그 전반의 개인정보 및 API 키 자동 마스킹
- **에러 분리**: 외부 응답에는 `404`/`500`과 `traceId`만 반환하고, 내부 `error_logs`에 마스킹된 원인과 스택을 기록
- **발행 안정성**: `risks`와 발행 대상을 포함한 승인 해시 검증, Jira 티켓 단건 체크포인트, 정상 종료 드레인(`SIGTERM`), 강제 종료 대비 `inFlightStep` 감지 및 수동 체크포인트 복구(`POST /api/runs/:id/publish-checkpoint`)
- **재발 방지 규칙 (Guardrails)**: 장애 해결 기록(`owner`/`developer`) → 사람 확정 규칙(`owner`)만 데이터 영역으로 주입 및 로컬 `.gitignore` 스냅샷(`data/guardrails/<slug>.md`) 자동 덮어쓰기
- **`.env` 어댑터 전환**:
  - **LLM**: Anthropic API(`ANTHROPIC_API_KEY`), OpenAI(`OPENAI_API_KEY`), Gemini(`GEMINI_API_KEY`), Ollama(`OLLAMA_BASE_URL`), 로컬 Claude CLI(`OPSGATE_LLM_PROVIDER=claude-cli`, `--tools ""`)
  - **메신저 · 문서 · 트래커**: Discord(알림 발송 + `POST /webhooks/discord` 버튼 승인), Notion, Jira — 미설정 항목은 Mock 모드로 동작
- **유출 스캔 및 성능 측정**: `pnpm check:oss`로 커밋 전 시크릿·PII 검사, `pnpm metrics:check`로 API 응답·테스트·번들 크기 측정([metrics/latest-report.png](./metrics/latest-report.png))

---

## 빠른 시작

### 방법 1: Docker Compose 원클릭 실행 (셀프호스팅 권장)

```bash
docker compose up -d --build
docker compose logs opsgate   # 최초 기동 시 1회 출력되는 32자리 Setup 코드 확인
```

- `http://localhost:3400`에 접속해 콘솔에 출력된 1회용 Setup 코드로 첫 `owner` 계정을 생성하면 바로 사용할 수 있습니다.
- `.env` 없이도 Mock 모드로 즉시 동작하며, `.env.example`을 `.env`로 복사해 키를 넣으면 LLM·Discord·Notion·Jira 실연동이 활성화됩니다.
- **Docker 내 AI 설정 주의**: 컨테이너 이미지에는 `claude` CLI가 포함되지 않아 `OPSGATE_LLM_PROVIDER=claude-cli`는 규칙 모드로 동작합니다. Docker에서는 API 키(`ANTHROPIC_API_KEY`·`OPENAI_API_KEY`·`GEMINI_API_KEY`)를 넣거나, 호스트 Ollama 연결 시 `OLLAMA_BASE_URL=http://host.docker.internal:11434`를 사용하세요(`docker-compose.yml`에 Linux용 `extra_hosts`가 포함돼 있습니다).
- **데이터 영속성 · 기존 DB 이전 · 백업**: SQLite(WAL 모드)와 재발 방지 규칙 스냅샷(`guardrails/*.md`)은 `opsgate_data` 볼륨(`/app/data`)에 보관됩니다. 기존 로컬 `apps/server/data/opsgate.sqlite`는 자동 이전되지 않으므로 WAL 유실 없이 아래 명령으로 옮기거나 백업하세요:
  ```bash
  # 기존 로컬 SQLite DB를 Docker 볼륨으로 이전
  # (먼저 로컬 `pnpm dev` 서버를 종료한 뒤 컨테이너를 중지하고 복사)
  docker compose stop opsgate
  docker run --rm -v opsgate_data:/data -v "$(pwd)/apps/server/data:/src:ro" alpine sh -c 'cp /src/opsgate.sqlite* /data/ && chown 1000:1000 /data/opsgate.sqlite*'
  docker compose start opsgate

  # 실행 중인 컨테이너에서 SQLite VACUUM INTO로 WAL 포함 무결성 백업 추출
  docker compose exec opsgate node --no-warnings -e "const { DatabaseSync } = require('node:sqlite'); new DatabaseSync('/app/data/opsgate.sqlite').exec(\"VACUUM INTO '/app/data/backup.sqlite'\")"
  docker compose cp opsgate:/app/data/backup.sqlite ./opsgate-backup.sqlite
  docker compose exec opsgate rm -f /app/data/backup.sqlite
  ```
- 기본적으로 `127.0.0.1:3400`(`OPSGATE_BIND_IP`)에만 바인딩됩니다. 외부 공개 시 앞단에 Caddy·Nginx·Cloudflare Tunnel(HTTPS)을 두세요. *(HTTPS 없는 사내 폐쇄망 HTTP나 Safari 로컬 HTTP 접속 시에만 `.env`에 `OPSGATE_COOKIE_SECURE=false`를 명시하세요.)*

### 방법 2: 로컬 Node.js 개발 실행

```bash
pnpm install
cp .env.example .env   # 선택 — .env 없이도 로컬 Mock 모드로 바로 동작
pnpm dev
```

- **어드민 UI**: `http://localhost:5173` (`pnpm build` 후에는 `http://localhost:3400`에서 단일 서버 서빙)
- **서버 API**: `http://127.0.0.1:3400` (`development`에서는 기본 `127.0.0.1` 로컬 전용 바인딩, 필요 시 `OPSGATE_HOST` 지정)
- **Swagger / OpenAPI 문서** (개발 환경 전용, `production` 자동 비활성): `http://localhost:3400/api-docs`
- **최초 최고 관리자(`owner`) 설정 (`.env` 기본 비밀번호 없음)**:
  - 빈 DB로 처음 실행하면 어드민 첫 화면이 **"최초 최고 관리자 설정"**으로 열립니다 (`POST /api/auth/setup`).
  - `NODE_ENV=production`이거나 로컬(`127.0.0.1`) 외 원격·프록시 경유 요청에서는 **서버 콘솔에 1회 출력되는 32자리 Setup 코드**를 입력해야 하며, 첫 `owner` 1명이 생성되는 즉시 설정 엔드포인트는 영구 잠금(`409`)됩니다.
  - 외부 네트워크나 리버스 프록시·터널 뒤에 공개할 때는 반드시 `NODE_ENV=production`으로 실행하세요.

---

## `.env` 플러그인 연동 표

> 서비스별 API 키 발급·권한·연결 단계별 상세 가이드 (LLM · Discord · Notion · Jira · Telegram 로드맵): **[docs/setup-integrations.ko.md](./docs/setup-integrations.ko.md)** ([English](./docs/setup-integrations.md))

연결할 서비스의 키만 `.env`에 넣으면 자동으로 `live` 모드로 전환됩니다:

| 연동 대상 | 환경변수 | 비고 |
|---|---|---|
| **LLM** | `OPSGATE_LLM_PROVIDER` (`auto` \| `anthropic` \| `claude-cli` \| `openai` \| `gemini` \| `ollama` \| `mock`) | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OLLAMA_BASE_URL` 중 입력하거나 `claude-cli`(개인 로컬 전용) 선택 |
| **Discord** | `DISCORD_BOT_TOKEN`, `DISCORD_PUBLIC_KEY`, `DISCORD_DEFAULT_CHANNEL_ID` | `POST /webhooks/discord`에서 Ed25519 + 5분 리플레이 검증 |
| **Notion** | `NOTION_API_KEY`, `NOTION_DATABASE_ID` | 대상 Notion DB에 Integration 연결 필요 |
| **Jira** | `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_PROJECT_KEY` | 액션 아이템별 Task 티켓 생성 + Notion 역링크 포함 |
| **알람 웹훅** | `OPSGATE_ALERT_WEBHOOK_SECRET` | `POST /webhooks/alerts`로 Alertmanager v4 및 범용·인프라 과금 알람 수신 (미설정 시 503 차단, Bearer / HMAC-SHA256 + 중복 방지) |

---

## 주요 명령

```bash
pnpm check:all      # 전체 검증 일괄 실행 (check:oss + build + typecheck + lint + test)
pnpm build          # shared + server(NestJS) + admin(Vite) 프로덕션 빌드
pnpm typecheck      # 전체 워크스페이스 TypeScript strict 검사
pnpm lint           # 전체 워크스페이스 린트 (ESLint + tsc)
pnpm test           # 유닛 + 통합·보안·OpenAPI 전수 테스트
pnpm test:unit      # 순수 유닛 테스트만 빠르게 실행
pnpm test:int       # NestJS 통합·RBAC·보안·에러 격리·OpenAPI 테스트
pnpm check:oss      # 오픈소스 공개 전 시크릿·PII·로컬 경로·금지 파일 스캔
pnpm metrics:check -- --label "작업 설명"  # 기준선 대비 API·테스트·번들 비교 + PNG 리포트 생성
pnpm metrics:save  -- --label "작업명"     # 새 기준선 저장 + 스크린샷 이력 보관
```

### 로컬 SQLite DB 접속 방법

로컬 DB 파일 위치는 `apps/server/data/opsgate.sqlite` (WAL 모드)입니다:

```bash
sqlite3 apps/server/data/opsgate.sqlite ".tables"
```

TablePlus, DBeaver, DB Browser for SQLite, VS Code SQLite Viewer 등으로 파일을 직접 열어 조회/수정할 수도 있습니다. (비밀번호는 `scrypt` 해시로 저장되므로 어드민 UI의 **계정·권한 관리** 탭에서 변경·삭제하는 것을 권장합니다.)

---

## 프로젝트 구조

- `packages/shared`: 서버와 어드민이 공유하는 도메인별 Zod 스키마·타입 (6개 모듈)
- `apps/server`: NestJS API (`bootstrap/`, `common/`, `config/`, `database/`, `integrations/`, `modules/`, `bench/`) 및 소스 미러링 테스트 (`test/unit/`, `test/integration/`, `test/helpers/`)
- `apps/admin`: Vite + React 어드민 콘솔 (`api/`, `components/`, `constants/`, `pages/`, `utils/`)
- `scripts/` & `.githooks/`: 0-dependency OSS 유출 검사기, 성능 벤치마크, `pre-commit` · `commit-msg` 훅
- `docs/`: 데모 실행 영상(`docs/assets/`) 및 오픈소스 공개 체크리스트(`docs/oss-release-checklist.md`)
