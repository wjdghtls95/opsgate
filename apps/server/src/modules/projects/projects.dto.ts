import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class ProjectOpsLinksDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: "https://grafana.example.com/d/payments-overview",
    description: "Grafana 또는 메트릭 대시보드 URL (빈 문자열·null 전달 시 삭제)",
  })
  grafanaUrl?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: "https://logs.example.com/app/discover?service=payments",
    description: "로그 탐색기(Loki·Datadog·CloudWatch 등) URL",
  })
  logsUrl?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: "https://console.aws.amazon.com/cost-management/home",
    description: "클라우드 비용·과금 대시보드 URL",
  })
  costUrl?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: "https://infra.example.com/projects/payments-api",
    description: "연계 인프라 시각화 앱(Terraform·미관리 자원 감지기) URL",
  })
  infraUrl?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: "https://docs.example.com/runbooks/payments",
    description: "장애 대응 런북 또는 운영 문서 URL",
  })
  runbookUrl?: string | null;
}

export class CreateProjectDto {
  @ApiProperty({
    type: String,
    example: "payments-api",
    description: "프로젝트 슬러그 (영문 소문자·숫자·하이픈만 허용, 2~40자)",
  })
  slug!: string;

  @ApiProperty({
    type: String,
    example: "결제 API 서비스",
    description: "프로젝트 이름",
  })
  name!: string;

  @ApiPropertyOptional({
    type: String,
    example: "결제·정산 장애 및 CS 자동 분석 프로젝트",
    description: "프로젝트 설명",
  })
  description?: string;

  @ApiPropertyOptional({
    type: String,
    example: "123456789012345678",
    description: "프로젝트 전용 Discord 채널 ID (선택)",
  })
  discordChannelId?: string;

  @ApiPropertyOptional({
    type: String,
    example: "00000000000000000000000000000000",
    description: "프로젝트 전용 Notion Database ID (선택)",
  })
  notionDatabaseId?: string;

  @ApiPropertyOptional({
    type: String,
    example: "PAY",
    description: "프로젝트 전용 Jira Project Key (선택)",
  })
  jiraProjectKey?: string;

  @ApiPropertyOptional({
    type: String,
    example: "https://github.com/example/payments-api",
    description: "연동할 외부 Git 저장소 URL (http/https 공개 주소만 허용, 내부망 차단)",
  })
  repoUrl?: string;

  @ApiPropertyOptional({
    type: ProjectOpsLinksDto,
    description: "외부 관제·로그·비용·인프라 시각화 바로가기 링크 (선택)",
  })
  opsLinks?: ProjectOpsLinksDto;
}
