import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class DiscordWebhookDto {
  @ApiProperty({
    type: Number,
    example: 1,
    description: "Discord Interaction type (1: PING, 3: MESSAGE_COMPONENT 승인 버튼)",
  })
  type!: number;

  @ApiPropertyOptional({
    type: String,
    example: "interaction-id-001",
    description: "Discord Interaction 고유 ID",
  })
  id?: string;

  @ApiPropertyOptional({
    type: Object,
    example: { custom_id: "opsgate:approve:run_example" },
    description: "버튼 클릭 시 custom_id 등 Interaction 데이터",
  })
  data?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: Object,
    example: { user: { id: "1234567890", username: "operator" } },
    description: "버튼을 누른 Discord 사용자 정보",
  })
  member?: Record<string, unknown>;
}

export class AlertWebhookDto {
  @ApiPropertyOptional({
    type: String,
    example: "infra-radar",
    description: "범용 알람 출처 (Alertmanager v4 포맷의 경우 alerts 배열 전달)",
  })
  source?: string;

  @ApiPropertyOptional({
    type: String,
    example: "payments-api",
    description: "대상 프로젝트 slug (미지정 시 쿼리 ?project 또는 기본 프로젝트)",
  })
  projectSlug?: string;

  @ApiPropertyOptional({
    type: String,
    example: "orphan-ec2-i-0abc1234",
    description: "중복 방지용 알람 ID",
  })
  alertId?: string;

  @ApiPropertyOptional({
    type: String,
    example: "high",
    description: "심각도 (critical | high | warning | medium | low | info)",
  })
  severity?: string;

  @ApiPropertyOptional({
    type: String,
    example: "미관리 EC2 인스턴스 과금 누수 감지",
    description: "범용 알람 제목",
  })
  title?: string;

  @ApiPropertyOptional({
    type: String,
    example: "Terraform 상태에 없는 ap-northeast-2 EC2 1대(월 예상 $148)가 14일째 실행 중입니다.",
    description: "범용 알람 상세 내용",
  })
  summary?: string;

  @ApiPropertyOptional({
    type: [Object],
    description: "Prometheus Alertmanager v4 alerts 배열 (Alertmanager 연동 시)",
  })
  alerts?: Array<Record<string, unknown>>;
}
