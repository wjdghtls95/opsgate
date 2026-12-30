import type { Request } from "express";
import type { UserPublic } from "@opsgate/shared";

export interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

export interface AuthenticatedRequest extends Request {
  user?: UserPublic;
}

export interface ExpressBodyParserError extends Error {
  status?: number;
  statusCode?: number;
  type?: string;
}
