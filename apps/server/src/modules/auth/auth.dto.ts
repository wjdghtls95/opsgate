import { ApiProperty } from "@nestjs/swagger";
import type { UserRole } from "@opsgate/shared";

export class LoginDto {
  @ApiProperty({
    type: String,
    example: "owner@opsgate.local",
    description: "로그인 계정 이메일",
  })
  email!: string;

  @ApiProperty({
    type: String,
    example: "change-me-strong-password-123!",
    description: "계정 비밀번호",
  })
  password!: string;
}

export class ChangePasswordDto {
  @ApiProperty({
    type: String,
    example: "current-password-123!",
    description: "현재 비밀번호",
  })
  currentPassword!: string;

  @ApiProperty({
    type: String,
    example: "new-strong-password-123!",
    minLength: 10,
    description: "새 비밀번호 (최소 10자)",
  })
  newPassword!: string;
}

export class CreateUserDto {
  @ApiProperty({
    type: String,
    example: "approver@opsgate.local",
    description: "새 계정 이메일",
  })
  email!: string;

  @ApiProperty({
    type: String,
    example: "운영 승인자",
    description: "표시 이름",
  })
  name!: string;

  @ApiProperty({
    type: String,
    example: "initial-strong-password-123!",
    minLength: 10,
    description: "초기 비밀번호 (최소 10자)",
  })
  password!: string;

  @ApiProperty({
    type: String,
    enum: ["owner", "approver", "developer", "viewer"],
    example: "approver",
    description: "부여할 RBAC 권한",
  })
  role!: UserRole;
}

export class UpdateUserRoleDto {
  @ApiProperty({
    type: String,
    enum: ["owner", "approver", "developer", "viewer"],
    example: "approver",
    description: "변경할 RBAC 권한",
  })
  role!: UserRole;
}

export class UpdateUserDiscordDto {
  @ApiProperty({
    type: String,
    nullable: true,
    example: "123456789012345678",
    description: "연결할 Discord 사용자 ID (17~20자리 숫자, 연결 해제 시 null)",
  })
  discordUserId!: string | null;
}

export class InitialSetupDto {
  @ApiProperty({
    type: String,
    example: "owner@opsgate.local",
    description: "최초 최고 관리자(owner) 이메일",
  })
  email!: string;

  @ApiProperty({
    type: String,
    example: "OpsGate Owner",
    required: false,
    description: "표시 이름 (기본값: Owner)",
  })
  name?: string;

  @ApiProperty({
    type: String,
    example: "my-strong-owner-password-123!",
    minLength: 10,
    description: "최초 관리자 비밀번호 (최소 10자)",
  })
  password!: string;

  @ApiProperty({
    type: String,
    required: false,
    example: "a1b2c3d4e5f6...",
    description: "운영 모드(NODE_ENV=production) 최초 기동 시 서버 콘솔에 1회 출력되는 Setup 코드",
  })
  setupCode?: string;
}
