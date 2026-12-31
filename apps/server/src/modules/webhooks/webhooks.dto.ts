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
