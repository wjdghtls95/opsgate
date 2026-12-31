import { Module, type DynamicModule } from "@nestjs/common";
import { OUTBOX_BACKOFF_TOKEN } from "../../common/constants/di-tokens.js";
import { AgentsModule } from "../agents/agents.module.js";
import { OutboxController } from "./outbox.controller.js";
import { OutboxWorker } from "./outbox.worker.js";

@Module({})
export class OutboxModule {
  static forRoot(outboxBackoffMs?: number): DynamicModule {
    return {
      module: OutboxModule,
      imports: [AgentsModule],
      controllers: [OutboxController],
      providers: [
        { provide: OUTBOX_BACKOFF_TOKEN, useValue: outboxBackoffMs },
        OutboxWorker,
      ],
      exports: [OutboxWorker],
    };
  }
}
