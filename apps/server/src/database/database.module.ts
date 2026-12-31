import { Global, Module } from "@nestjs/common";
import { ErrorLogsRepository } from "./repositories/error-logs.repository.js";
import { GuardrailsRepository } from "./repositories/guardrails.repository.js";
import { OutboxRepository } from "./repositories/outbox.repository.js";
import { PricingRulesRepository } from "./repositories/pricing-rules.repository.js";
import { ProjectsRepository } from "./repositories/projects.repository.js";
import { RunsRepository } from "./repositories/runs.repository.js";
import { SessionsRepository } from "./repositories/sessions.repository.js";
import { UsersRepository } from "./repositories/users.repository.js";
import { SqliteClientService } from "./sqlite-client.service.js";

const REPOSITORIES = [
  ProjectsRepository,
  UsersRepository,
  SessionsRepository,
  PricingRulesRepository,
  RunsRepository,
  OutboxRepository,
  ErrorLogsRepository,
  GuardrailsRepository,
];

@Global()
@Module({
  providers: [SqliteClientService, ...REPOSITORIES],
  exports: [SqliteClientService, ...REPOSITORIES],
})
export class DatabaseModule {}
