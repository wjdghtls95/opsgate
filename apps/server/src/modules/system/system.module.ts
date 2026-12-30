import { Module } from "@nestjs/common";
import { ConnectorCheckService } from "./connector-check.service.js";
import { SystemController } from "./system.controller.js";

@Module({
  controllers: [SystemController],
  providers: [ConnectorCheckService],
  exports: [ConnectorCheckService],
})
export class SystemModule {}
