import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";
import { SESSION_COOKIE_NAME } from "../common/constants/auth.constants.js";

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const docConfig = new DocumentBuilder()
    .setTitle("OpsGate API")
    .setDescription("키값 플러그인 멀티 에이전트 협업·분석·승인 원장·에러 진단 API (v0.1)")
    .setVersion("0.1.0")
    .addCookieAuth(SESSION_COOKIE_NAME)
    .build();

  return SwaggerModule.createDocument(app, docConfig);
}

export const SWAGGER_UI_PATH = "api-docs";
export const SWAGGER_JSON_PATH = "api-docs-json";

/**
 * Mounts Swagger UI at `/api-docs` ONLY outside production (`NODE_ENV !== "production"`).
 */
export function setupSwagger(app: INestApplication, nodeEnv: string): OpenAPIObject | null {
  if (nodeEnv === "production") {
    return null;
  }

  const document = buildOpenApiDocument(app);

  SwaggerModule.setup(SWAGGER_UI_PATH, app, document, {
    jsonDocumentUrl: SWAGGER_JSON_PATH,
  });

  return document;
}
