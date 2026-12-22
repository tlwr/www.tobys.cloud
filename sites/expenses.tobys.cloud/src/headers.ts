import type { Context } from "hono";

export function securityHeaders(nonce: string): Record<string, string> {
  return {
    "Content-Security-Policy": [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline' https://assets.tobys.cloud",
      "img-src 'self' https://assets.tobys.cloud",
      "font-src 'self' https://assets.tobys.cloud",
      "connect-src 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "object-src 'none'",
    ].join("; "),
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  };
}

export function applySecurityHeaders(c: Context, nonce: string): void {
  const status = c.res.status;
  if (status === 204 || status === 304) {
    return;
  }
  const type = c.res.headers.get("content-type") ?? "";
  if (
    !type.includes("text/html") &&
    !type.includes("application/json") &&
    !type.startsWith("text/plain") &&
    type !== ""
  ) {
    return;
  }
  for (const [name, value] of Object.entries(securityHeaders(nonce))) {
    c.header(name, value);
  }
}
