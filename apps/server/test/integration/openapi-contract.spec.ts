import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOpenApiDocument, setupSwagger } from "../../src/bootstrap/swagger.js";
import { collectRegisteredRoutes, createTestApp, type TestAppContext } from "../helpers/test-app.factory.js";

interface OpenApiParameter {
  name: string;
  in: string;
  required?: boolean;
  schema?: { enum?: string[] };
}

interface OpenApiOperation {
  summary?: string;
  parameters?: OpenApiParameter[];
  requestBody?: {
    content?: Record<string, { schema?: unknown }>;
  };
  security?: Array<Record<string, unknown>>;
}

const ROUTES_REQUIRING_JSON_BODY = [
  "POST /api/auth/setup",
  "POST /api/auth/login",
  "PATCH /api/auth/password",
  "POST /api/users",
  "PATCH /api/users/{id}/role",
  "POST /api/projects",
  "PATCH /api/projects/{id}/ops-links",
  "POST /api/runs/ingest",
  "POST /api/runs/{id}/approve",
  "POST /webhooks/discord",
  "POST /webhooks/alerts",
];

const PUBLIC_ROUTES = new Set([
  "GET /api/health",
  "GET /api/auth/setup-status",
  "POST /api/auth/setup",
  "POST /api/auth/login",
  "POST /api/auth/logout",
  "POST /webhooks/discord",
  "POST /webhooks/alerts",
]);

describe("Integration: OpenAPI Contract Coverage", () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it("documents every route with summary, path/query/body schemas, cookie auth, and disables Swagger in production", () => {
    const document = buildOpenApiDocument(ctx.app);
    const registeredRoutes = collectRegisteredRoutes(ctx.app);

    expect(registeredRoutes.length).toBeGreaterThanOrEqual(20);

    for (const route of registeredRoutes) {
      const routeKey = `${route.method.toUpperCase()} ${route.path}`;
      const pathItem = document.paths[route.path] as Record<string, OpenApiOperation> | undefined;

      expect(pathItem, `Missing OpenAPI path: ${routeKey}`).toBeDefined();

      const operation = pathItem?.[route.method];
      expect(operation, `Missing OpenAPI method: ${routeKey}`).toBeDefined();
      expect(operation?.summary?.trim().length, `Empty summary on ${routeKey}`).toBeGreaterThan(0);

      // Every `{param}` placeholder in the path must be documented as a required path parameter
      const pathPlaceholders = [...route.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
      for (const placeholder of pathPlaceholders) {
        const param = operation?.parameters?.find((p) => p.in === "path" && p.name === placeholder);
        expect(param, `Missing @ApiParam("${placeholder}") on ${routeKey}`).toBeDefined();
        expect(param?.required, `Path param "${placeholder}" must be required on ${routeKey}`).toBe(true);
      }

      // Every protected route must advertise cookie authentication in Swagger
      if (!PUBLIC_ROUTES.has(routeKey)) {
        expect(operation?.security?.length, `Missing @ApiCookieAuth() on ${routeKey}`).toBeGreaterThan(0);
      }
    }

    // Every body-accepting route must expose an application/json requestBody schema
    for (const routeKey of ROUTES_REQUIRING_JSON_BODY) {
      const [method, path] = routeKey.split(" ");
      const operation = (document.paths[path] as Record<string, OpenApiOperation> | undefined)?.[method.toLowerCase()];
      const schema = operation?.requestBody?.content?.["application/json"]?.schema;
      expect(schema, `Missing @ApiBody schema on ${routeKey}`).toBeDefined();
    }

    // Optional query filters must be declared with required=false
    for (const path of ["/api/runs", "/api/outbox", "/api/errors"]) {
      const op = (document.paths[path] as Record<string, OpenApiOperation> | undefined)?.get;
      const projectIdParam = op?.parameters?.find((p) => p.in === "query" && p.name === "projectId");
      expect(projectIdParam, `Missing optional @ApiQuery("projectId") on GET ${path}`).toBeDefined();
      expect(projectIdParam?.required).toBe(false);
    }

    // GET /api/connectors must expose clickable enum dropdown for ?target
    const connectorsGet = (document.paths["/api/connectors"] as Record<string, OpenApiOperation> | undefined)?.get;
    const targetParam = connectorsGet?.parameters?.find((p) => p.in === "query" && p.name === "target");
    expect(targetParam?.required).toBe(false);
    expect(targetParam?.schema?.enum).toEqual(["all", "llm", "discord", "notion", "jira"]);

    // Discord webhook must document signature headers
    const discordPost = (document.paths["/webhooks/discord"] as Record<string, OpenApiOperation> | undefined)?.post;
    expect(discordPost?.parameters?.some((p) => p.in === "header" && p.name === "x-signature-ed25519")).toBe(true);
    expect(discordPost?.parameters?.some((p) => p.in === "header" && p.name === "x-signature-timestamp")).toBe(true);

    expect(setupSwagger(ctx.app, "production")).toBeNull();
  });
});
