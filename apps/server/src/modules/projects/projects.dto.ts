import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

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
}
