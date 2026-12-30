import { Module } from "@nestjs/common";
import { RateLimitService } from "../../common/services/rate-limit.service.js";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { UsersController } from "./users.controller.js";

@Module({
  controllers: [AuthController, UsersController],
  providers: [RateLimitService, AuthService],
  exports: [AuthService, RateLimitService],
})
export class AuthModule {}
