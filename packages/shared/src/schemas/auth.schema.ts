import { z } from "zod";

export const UserRoleSchema = z.enum(["owner", "approver", "developer", "viewer"]);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const LoginInputSchema = z.object({
  email: z.string().email().max(120),
  password: z.string().min(1).max(200),
});
export type LoginInput = z.infer<typeof LoginInputSchema>;

export const CreateUserInputSchema = z.object({
  email: z.string().email().max(120),
  name: z.string().min(1).max(60),
  password: z.string().min(10).max(200),
  role: UserRoleSchema,
});
export type CreateUserInput = z.infer<typeof CreateUserInputSchema>;

export const DISCORD_USER_ID_PATTERN = /^\d{17,20}$/;

export const UpdateUserRoleInputSchema = z.object({
  role: UserRoleSchema,
});
export type UpdateUserRoleInput = z.infer<typeof UpdateUserRoleInputSchema>;

export const UpdateUserDiscordInputSchema = z.object({
  discordUserId: z
    .string()
    .trim()
    .regex(DISCORD_USER_ID_PATTERN, "Discord 사용자 ID는 17~20자리 숫자(Snowflake)여야 합니다")
    .nullable(),
});
export type UpdateUserDiscordInput = z.infer<typeof UpdateUserDiscordInputSchema>;

export const ChangePasswordInputSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(10).max(200),
});
export type ChangePasswordInput = z.infer<typeof ChangePasswordInputSchema>;

export const InitialSetupInputSchema = z.object({
  email: z.string().email().max(120),
  name: z.string().min(1).max(60).default("Owner"),
  password: z.string().min(10).max(200),
  setupCode: z.string().max(128).optional(),
});
export type InitialSetupInput = z.infer<typeof InitialSetupInputSchema>;

export interface UserPublic {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  discordUserId: string | null;
  createdAt: string;
}
