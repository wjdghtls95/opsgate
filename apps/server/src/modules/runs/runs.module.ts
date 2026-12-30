import { Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module.js";
import { RunsController } from "./runs.controller.js";

@Module({
  imports: [AgentsModule],
  controllers: [RunsController],
})
export class RunsModule {}
