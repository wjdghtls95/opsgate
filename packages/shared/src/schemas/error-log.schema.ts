export interface ErrorLogRecord {
  id: string;
  traceId: string;
  projectId: string | null;
  runId: string | null;
  errorCode: string;
  httpStatus: number;
  layer: string;
  exceptionName: string;
  internalMessage: string;
  stackTrace: string | null;
  requestMethod: string | null;
  requestPath: string | null;
  resolved: boolean;
  createdAt: string;
}

export interface ApiErrorResponse {
  error: string;
  code: string;
  traceId: string;
}
