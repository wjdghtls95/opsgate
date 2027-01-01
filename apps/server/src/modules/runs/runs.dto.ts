import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type { ApprovalDecision, EventSource } from "@opsgate/shared";

export class ThreadMessageDto {
  @ApiProperty({
    type: String,
    example: "pm-kim",
    description: "메시지 작성자",
  })
  author!: string;

  @ApiProperty({
    type: String,
    example: "결제 실패 CS가 이번 주 14건 -> 38건으로 급증했습니다. 원인 분석 및 대응 티켓 생성 부탁드립니다.",
    description: "메시지 본문",
  })
  content!: string;

  @ApiPropertyOptional({
    type: String,
    example: "2026-12-31T01:00:00.000Z",
    description: "메시지 작성 시각 (ISO-8601, 선택)",
  })
  timestamp?: string;
}

export class IngestThreadDto {
  @ApiPropertyOptional({
    type: String,
    example: "proj_default",
    default: "proj_default",
    description: "대상 프로젝트 ID",
  })
  projectId?: string;

  @ApiPropertyOptional({
    type: String,
    enum: ["discord", "slack", "webhook", "admin"],
    default: "admin",
    example: "admin",
    description: "스레드 인입 출처",
  })
  source?: EventSource;

  @ApiPropertyOptional({
    type: String,
    example: "demo-channel",
    default: "demo-channel",
    description: "원본 채널 ID (Discord 연동 시 17~20자리 Snowflake 또는 시뮬레이터용 demo-channel)",
  })
  channelId?: string;

  @ApiPropertyOptional({
    type: String,
    example: "thread-20261231-01",
    default: "demo-thread",
    description: "원본 스레드 ID",
  })
  threadId?: string;

  @ApiPropertyOptional({
    type: String,
    example: "operator",
    default: "operator",
    description: "요청자 이름",
  })
  author?: string;

  @ApiProperty({
    type: String,
    example: "결제 실패율 급증 CS 원인 분석 요청",
    description: "스레드 제목",
  })
  title!: string;

  @ApiProperty({
    type: () => [ThreadMessageDto],
    description: "분석할 대화 메시지 목록 (최소 1건)",
  })
  messages!: ThreadMessageDto[];

  @ApiPropertyOptional({
    type: String,
    example: "ingest-key-20261231-01",
    description: "중복 인입 방지 멱등성 키 (선택)",
  })
  idempotencyKey?: string;
}

export class ApprovalDecisionDto {
  @ApiProperty({
    type: String,
    enum: ["approved", "held", "rejected"],
    example: "approved",
    description: "승인 결정 (approved: 발행 실행, held: 보류, rejected: 거부 — 사유 필수)",
  })
  decision!: ApprovalDecision;

  @ApiPropertyOptional({
    type: String,
    example: "분석 내용과 비용 추정 확인 완료, Notion/Jira 발행 승인합니다.",
    description: "결정 사유 (rejected 시 필수)",
  })
  reason?: string;

  @ApiProperty({
    type: String,
    example: "a1b2c3d4e5f60708",
    description: "TOCTOU 변조 방지용 payloadHash (Run 상세의 16자리 hex payloadHash 필수)",
  })
  expectedHash!: string;
}

export class RecordPublishCheckpointDto {
  @ApiPropertyOptional({
    type: String,
    example: "https://www.notion.so/opsgate-summary-1234",
    description: "외부 Notion에 이미 생성된 페이지 URL (타임아웃 복구 시 입력)",
  })
  notionUrl?: string;

  @ApiPropertyOptional({
    type: String,
    example: "OPS-101",
    description: "외부 Jira에 이미 생성된 티켓 키 (예: OPS-101)",
  })
  jiraKey?: string;

  @ApiPropertyOptional({
    type: String,
    example: "https://example.atlassian.net/browse/OPS-101",
    description: "외부 Jira 티켓 URL (선택 — 비우면 JIRA_BASE_URL 기준 자동 조합)",
  })
  jiraUrl?: string;

  @ApiPropertyOptional({
    type: Boolean,
    default: true,
    example: true,
    description: "체크포인트 저장 직후 남은 항목 발행을 즉시 이어서 진행할지 여부 (기본 true)",
  })
  resumePublish?: boolean;
}
