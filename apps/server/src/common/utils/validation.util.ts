import type { ZodType, ZodTypeDef } from "zod";
import { AppError } from "../errors/app.error.js";

export interface ValidationErrorContext {
  layer: string;
  publicMessage: string;
  projectId?: string;
  runId?: string;
}

export function parseOrThrow<TOutput, TDef extends ZodTypeDef = ZodTypeDef, TInput = TOutput>(
  schema: ZodType<TOutput, TDef, TInput>,
  input: unknown,
  context: ValidationErrorContext,
): TOutput {
  const result = schema.safeParse(input);

  if (!result.success) {
    throw new AppError({
      code: "VALIDATION_FAILED",
      httpStatus: 400,
      layer: context.layer,
      internalMessage: JSON.stringify(result.error.issues),
      publicMessage: context.publicMessage,
      projectId: context.projectId,
      runId: context.runId,
    });
  }

  return result.data;
}
