import type { NextFunction, Request, Response } from "express";

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "img-src 'self' https://quickchart.io https://kroki.io data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'unsafe-inline'",
].join("; ");

/**
 * Hardens every HTTP response with strict security headers.
 */
export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-XSS-Protection", "0");
  res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);

  next();
}
