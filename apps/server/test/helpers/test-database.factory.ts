import { ConfigService } from "../../src/config/config.service.js";
import { loadConfig } from "../../src/config/config.loader.js";
import { ErrorLogsRepository } from "../../src/database/repositories/error-logs.repository.js";
import { OutboxRepository } from "../../src/database/repositories/outbox.repository.js";
import { PricingRulesRepository } from "../../src/database/repositories/pricing-rules.repository.js";
import { ProjectsRepository } from "../../src/database/repositories/projects.repository.js";
import { RunsRepository } from "../../src/database/repositories/runs.repository.js";
import { SessionsRepository } from "../../src/database/repositories/sessions.repository.js";
import { UsersRepository } from "../../src/database/repositories/users.repository.js";
import { SqliteClientService } from "../../src/database/sqlite-client.service.js";

export interface TestDatabaseContext {
  config: ConfigService;
  sqlite: SqliteClientService;
  projects: ProjectsRepository;
  users: UsersRepository;
  sessions: SessionsRepository;
  pricingRules: PricingRulesRepository;
  runs: RunsRepository;
  outbox: OutboxRepository;
  errorLogs: ErrorLogsRepository;
  close(): void;
}

export function createInMemoryDatabase(): TestDatabaseContext {
  const config = new ConfigService(loadConfig({ OPSGATE_DB_PATH: ":memory:", NODE_ENV: "test" }));
  const sqlite = new SqliteClientService(config);

  const projects = new ProjectsRepository(sqlite);
  const users = new UsersRepository(sqlite);
  const sessions = new SessionsRepository(sqlite);
  const pricingRules = new PricingRulesRepository(sqlite);
  const runs = new RunsRepository(sqlite, projects);
  const outbox = new OutboxRepository(sqlite);
  const errorLogs = new ErrorLogsRepository(sqlite);

  return {
    config,
    sqlite,
    projects,
    users,
    sessions,
    pricingRules,
    runs,
    outbox,
    errorLogs,
    close: () => sqlite.close(),
  };
}
