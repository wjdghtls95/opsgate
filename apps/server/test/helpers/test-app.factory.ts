import "reflect-metadata";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import request, { type Response as SupertestResponse } from "supertest";
import { AppModule } from "../../src/app.module.js";
import { configureOpsGateApp } from "../../src/bootstrap/configure-app.js";
import { loadConfig } from "../../src/config/config.loader.js";
import type { DocsAdapter, LlmProvider, TrackerAdapter } from "../../src/integrations/integrations.types.js";
import { MockMessengerAdapter } from "../../src/integrations/mock/mock.adapters.js";
import { FaultInjectableDocsAdapter, FaultInjectableTrackerAdapter } from "./fault-adapters.js";

export interface RegisteredRoute {
  method: string;
  path: string;
}

interface ExpressRouteLayer {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
  };
}

interface ExpressAppInternal {
  router?: { stack?: ExpressRouteLayer[] };
  _router?: { stack?: ExpressRouteLayer[] };
}

export interface TestAppContext {
  app: INestApplication;
  ownerCookie: string;
  docsAdapter: FaultInjectableDocsAdapter;
  trackerAdapter: FaultInjectableTrackerAdapter;
  messengerAdapter: MockMessengerAdapter;
  discordPublicKeyHex: string;
  discordPrivateKey: KeyObject;
  bootstrapEmail: string;
  bootstrapPassword: string;
  close(): Promise<void>;
}

export function extractCookieHeader(response: SupertestResponse): string {
  const raw = response.headers["set-cookie"];

  if (!raw) {
    return "";
  }

  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((cookie) => cookie.split(";")[0]).join("; ");
}

export function collectRegisteredRoutes(app: INestApplication): RegisteredRoute[] {
  const instance = app.getHttpAdapter().getInstance() as ExpressAppInternal;
  const stack = instance.router?.stack ?? instance._router?.stack ?? [];
  const routes: RegisteredRoute[] = [];

  for (const layer of stack) {
    if (!layer.route?.path || !layer.route.methods) {
      continue;
    }

    const rawPath = String(layer.route.path);

    if (rawPath.startsWith("/api-docs")) {
      continue;
    }

    const normalizedPath = rawPath.replace(/:([a-zA-Z0-9_]+)/g, "{$1}");

    for (const [method, enabled] of Object.entries(layer.route.methods)) {
      if (enabled && method !== "_all") {
        routes.push({ method: method.toLowerCase(), path: normalizedPath });
      }
    }
  }

  return routes;
}

export async function createTestApp(
  envOverrides: Partial<NodeJS.ProcessEnv> = {},
  customDeps: { llm?: LlmProvider; docs?: DocsAdapter; tracker?: TrackerAdapter } = {},
): Promise<TestAppContext> {
  const bootstrapEmail = "owner@opsgate.local";
  const bootstrapPassword = "OwnerPass!2026Strong";

  const keyPair = generateKeyPairSync("ed25519");
  const spki = keyPair.publicKey.export({ format: "der", type: "spki" });
  const discordPublicKeyHex = spki.subarray(spki.length - 32).toString("hex");

  const docsAdapter = new FaultInjectableDocsAdapter();
  const trackerAdapter = new FaultInjectableTrackerAdapter();
  const messengerAdapter = new MockMessengerAdapter();

  const config = loadConfig({
    NODE_ENV: "test",
    OPSGATE_DB_PATH: ":memory:",
    OPSGATE_BOOTSTRAP_EMAIL: bootstrapEmail,
    OPSGATE_BOOTSTRAP_PASSWORD: bootstrapPassword,
    OPSGATE_ALLOW_SELF_APPROVAL: "true",
    DISCORD_PUBLIC_KEY: discordPublicKeyHex,
    ...envOverrides,
  });

  const app = await NestFactory.create(
    AppModule.register({
      config,
      docs: customDeps.docs ?? docsAdapter,
      messenger: messengerAdapter,
      tracker: customDeps.tracker ?? trackerAdapter,
      llm: customDeps.llm,
      outboxBackoffMs: 0,
    }),
    { bodyParser: false, logger: false },
  );

  configureOpsGateApp(app, { serveAdmin: false, enableSwagger: false });
  await app.init();

  const loginResponse = await request(app.getHttpServer())
    .post("/api/auth/login")
    .send({ email: bootstrapEmail, password: bootstrapPassword })
    .expect(201);

  const ownerCookie = extractCookieHeader(loginResponse);

  return {
    app,
    ownerCookie,
    docsAdapter,
    trackerAdapter,
    messengerAdapter,
    discordPublicKeyHex,
    discordPrivateKey: keyPair.privateKey,
    bootstrapEmail,
    bootstrapPassword,
    close: () => app.close(),
  };
}
