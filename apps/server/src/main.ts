import "reflect-metadata";
import { Logger, type LogLevel } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { configureOpsGateApp } from "./bootstrap/configure-app.js";
import { getConnectorStatuses } from "./config/config.loader.js";
import { ConfigService } from "./config/config.service.js";
import { OutboxWorker } from "./modules/outbox/outbox.worker.js";

function resolveLogLevels(nodeEnv: string | undefined): LogLevel[] {
  if (nodeEnv === "test") {
    return [];
  }

  if (nodeEnv === "production") {
    return ["error", "warn"];
  }

  return ["log", "warn", "error"];
}

async function bootstrap(): Promise<void> {
  const logger = new Logger("OpsGate");
  const app = await NestFactory.create(AppModule.register(), {
    bodyParser: false,
    logger: resolveLogLevels(process.env.NODE_ENV),
  });

  configureOpsGateApp(app, { serveAdmin: true, enableSwagger: true });
  app.enableShutdownHooks();

  const config = app.get(ConfigService).value;
  const worker = app.get(OutboxWorker);

  if (config.nodeEnv === "production" && !config.cookieSecure) {
    logger.warn(
      "[Security] OPSGATE_COOKIE_SECURE=false is set in production. " +
        "Use this only on trusted private HTTP networks; place OpsGate behind HTTPS and re-enable Secure cookies before exposing externally.",
    );
  }

  worker.start(2500);
  await app.listen(config.port, config.host);

  const connectorModes = getConnectorStatuses(config)
    .map((connector) => `${connector.name}=${connector.mode}`)
    .join(", ");

  logger.log(`Server listening on http://${config.host}:${config.port} (${connectorModes})`);

  if (config.nodeEnv !== "production") {
    logger.log(`Swagger UI available at http://localhost:${config.port}/api-docs`);
  }
}

void bootstrap();
