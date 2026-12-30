export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_HTTP_TIMEOUT_MS,
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;

  return fetch(url, { ...init, signal });
}

export async function readErrorSnippet(response: Response, maxLength = 200): Promise<string> {
  const bodyText = await response.text().catch(() => "");
  return bodyText.slice(0, maxLength);
}
