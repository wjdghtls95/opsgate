import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type { EventCategory } from "@opsgate/shared";

export class CreateResolutionDto {
  @ApiProperty({
    type: String,
    example: "외부 결제 웹훅 타임아웃이 3초로 짧아 간헐적 지연 시 재시도 없이 실패함",
    description: "사람이 확인한 장애/이슈의 근본 원인 (5~500자)",
  })
  rootCause!: string;

  @ApiProperty({
    type: String,
    example: "웹훅 타임아웃을 10초로 상향하고 멱등성 키 기반 지수 백오프 재시도를 적용함",
    description: "실제 적용한 해결 조치 요약 (5~500자)",
  })
  fixSummary!: string;

  @ApiPropertyOptional({
    type: String,
    example: "https://github.com/example/repo/pull/42",
    description: "해결 근거 PR/커밋/문서 링크 (http/https, 선택)",
  })
  evidenceUrl?: string;

  @ApiPropertyOptional({
    type: Boolean,
    default: true,
    example: true,
    description: "해결 기록 기반으로 AI 재발 방지 규칙 초안을 자동 생성할지 여부",
  })
  generateDraft?: boolean;
}

export class CreateGuardrailDto {
  @ApiPropertyOptional({
    type: String,
    default: "proj_default",
    example: "proj_default",
    description: "대상 프로젝트 ID",
  })
  projectId?: string;

  @ApiPropertyOptional({
    type: String,
    example: "run_example",
    description: "근거 실행(Run) ID (선택)",
  })
  sourceRunId?: string;

  @ApiProperty({
    type: String,
    enum: ["cs_analysis", "feature_request", "incident", "security", "general"],
    example: "incident",
    description: "규칙 적용 카테고리",
  })
  category!: EventCategory;

  @ApiProperty({
    type: String,
    example: "외부 결제 웹훅 호출은 최소 10초 타임아웃과 멱등성 키를 필수로 지정한다.",
    description: "200자 이하 한 줄 규칙 (URL·코드블록·셸 명령어·줄바꿈 금지)",
  })
  ruleText!: string;

  @ApiPropertyOptional({
    type: Number,
    default: 90,
    example: 90,
    description: "재검토 만료 기간(일, 1~365, 기본 90일)",
  })
  reviewDays?: number;
}

export class SupersedeGuardrailDto {
  @ApiProperty({
    type: String,
    example: "외부 결제 웹훅 호출은 최소 10초 타임아웃, 멱등성 키, 지수 백오프를 모두 적용한다.",
    description: "기존 규칙을 대체할 새 초안 문구 (기존 행은 덮어쓰지 않고 새 행 생성)",
  })
  ruleText!: string;

  @ApiPropertyOptional({
    type: String,
    enum: ["cs_analysis", "feature_request", "incident", "security", "general"],
    example: "incident",
    description: "카테고리 변경 시 지정 (선택)",
  })
  category?: EventCategory;

  @ApiPropertyOptional({
    type: Number,
    default: 90,
    example: 90,
    description: "재검토 만료 기간(일, 기본 90일)",
  })
  reviewDays?: number;
}

export class RetireGuardrailDto {
  @ApiProperty({
    type: String,
    example: "신규 결제 게이트웨이 SDK로 교체되어 더 이상 적용되지 않음",
    description: "규칙 폐기 사유 (최소 2자)",
  })
  reason!: string;
}
