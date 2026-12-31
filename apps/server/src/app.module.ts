import { Module, type DynamicModule } from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { GlobalExceptionFilter } from "./common/filters/global-exception.filter.js";
import { RolesGuard } from "./common/guards/roles.guard.js";
import { ConfigModule } from "./config/config.module.js";
import type { OpsGateConfig } from "./config/config.types.js";
import { DatabaseModule } from "./database/database.module.js";
import { IntegrationsModule, type IntegrationsModuleOptions } from "./integrations/integrations.module.js";
import { AgentsModule } from "./modules/agents/agents.module.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { ErrorsModule } from "./modules/errors/errors.module.js";
import { GuardrailsModule } from "./modules/guardrails/guardrails.module.js";
import { OutboxModule } from "./modules/outbox/outbox.module.js";
import { ProjectsModule } from "./modules/projects/projects.module.js";
import { RunsModule } from "./modules/runs/runs.module.js";
import { SystemModule } from "./modules/system/system.module.js";
import { WebhooksModule } from "./modules/webhooks/webhooks.module.js";

export interface OpsGateModuleOptions extends IntegrationsModuleOptions {
  config?: OpsGateConfig;
  outboxBackoffMs?: number;
}

@Module({})
export class AppModule {
  static register(options: OpsGateModuleOptions = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(options.config),
        DatabaseModule,
        IntegrationsModule.forRoot({
          messenger: options.messenger,
          docs: options.docs,
          tracker: options.tracker,
          llm: options.llm,
        }),
        SystemModule,
        AuthModule,
        ProjectsModule,
        ErrorsModule,
        GuardrailsModule,
        AgentsModule,
        RunsModule,
        OutboxModule.forRoot(options.outboxBackoffMs),
        WebhooksModule,
      ],
      providers: [
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: APP_FILTER, useClass: GlobalExceptionFilter },
      ],
    };
  }
}
