const FORBIDDEN_HOSTS = new Set([
  "localhost",
  "0.0.0.0",
  "::1",
  "metadata.google.internal",
]);

const PRIVATE_IP_PATTERNS = [
  /^127\./,
  /^10\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^fc00:|^fe80:|^fd/,
];

/**
 * SSRF Guard: rejects non-HTTP(S) schemes and private/link-local/loopback hosts.
 */
export function assertSafeExternalUrl(rawUrl: string): URL {
  let parsed: URL;

  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid URL format");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Disallowed URL scheme: ${parsed.protocol}`);
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (FORBIDDEN_HOSTS.has(host)) {
    throw new Error(`SSRF blocked host: ${host}`);
  }

  if (PRIVATE_IP_PATTERNS.some((pattern) => pattern.test(host))) {
    throw new Error(`SSRF blocked private IP: ${host}`);
  }

  return parsed;
}
