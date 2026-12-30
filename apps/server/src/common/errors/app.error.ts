export interface AppErrorOptions {
  code: string;
  httpStatus: number;
  layer: string;
  internalMessage: string;
  publicMessage?: string;
  projectId?: string;
  runId?: string;
}

export class AppError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly layer: string;
  readonly publicMessage: string;
  readonly projectId?: string;
  readonly runId?: string;

  constructor(options: AppErrorOptions) {
    super(options.internalMessage);
    this.name = "AppError";
    this.code = options.code;
    this.httpStatus = options.httpStatus;
    this.layer = options.layer;
    this.publicMessage = resolveDefaultPublicMessage(options);
    this.projectId = options.projectId;
    this.runId = options.runId;
  }
}

function resolveDefaultPublicMessage(options: AppErrorOptions): string {
  if (options.publicMessage) {
    return options.publicMessage;
  }

  if (options.httpStatus === 404) {
    return "Not Found";
  }

  if (options.httpStatus >= 500) {
    return "Internal Server Error";
  }

  return options.internalMessage;
}
