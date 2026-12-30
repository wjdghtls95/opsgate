import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOpenApiDocument, setupSwagger } from "../../src/bootstrap/swagger.js";
import { collectRegisteredRoutes, createTestApp, type TestAppContext } from "../helpers/test-app.factory.js";

describe("Integration: OpenAPI Contract Coverage", () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it("documents every registered API route with a non-empty summary and disables Swagger in production", () => {
    const document = buildOpenApiDocument(ctx.app);
    const registeredRoutes = collectRegisteredRoutes(ctx.app);

    expect(registeredRoutes.length).toBeGreaterThanOrEqual(15);

    for (const route of registeredRoutes) {
      const pathItem = document.paths[route.path] as Record<string, { summary?: string }> | undefined;

      expect(pathItem, `Missing OpenAPI path: ${route.method.toUpperCase()} ${route.path}`).toBeDefined();

      const operation = pathItem?.[route.method];
      expect(operation, `Missing OpenAPI method: ${route.method.toUpperCase()} ${route.path}`).toBeDefined();
      expect(
        operation?.summary?.trim().length,
        `Empty summary on ${route.method.toUpperCase()} ${route.path}`,
      ).toBeGreaterThan(0);
    }

    expect(setupSwagger(ctx.app, "production")).toBeNull();
  });
});
