import { SetMetadata } from "@nestjs/common";
import type { UserRole } from "@opsgate/shared";
import { ROLES_KEY } from "../constants/auth.constants.js";

export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);
