import type { ApiErrorResponse } from "@opsgate/shared";

export async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const payload = (await response.json().catch(() => ({}))) as Partial<ApiErrorResponse> & Record<string, unknown>;

  if (!response.ok) {
    const traceSuffix = payload.traceId ? ` (traceId: ${String(payload.traceId)})` : "";
    const message = payload.error ? String(payload.error) : `HTTP ${response.status}`;
    throw new Error(`${message}${traceSuffix}`);
  }

  return payload as T;
}
