/* ============================================================
   Explicit CORS.

   Same-origin browser use needs no CORS headers. Cross-origin API
   consumers must be listed in CORS_ALLOWED_ORIGINS; there is never a
   wildcard and credentials are never allowed.
   ============================================================ */

import type { SecurityConfig } from "@/lib/security/config";

export const CORS_ALLOWED_METHODS = "GET, HEAD, OPTIONS";
export const CORS_ALLOWED_HEADERS = "Accept, Content-Type";
export const CORS_MAX_AGE_SECONDS = 600;

export interface CorsResult {
  /** True when the request Origin is explicitly allowed. */
  allowed: boolean;
  headers: Record<string, string>;
}

export function corsForRequest(request: {
  method: string;
  headers: Headers;
}, config: SecurityConfig): CorsResult {
  const origin = request.headers.get("origin");
  if (!origin || !config.corsAllowedOrigins.includes(origin)) {
    return { allowed: false, headers: { Vary: "Origin" } };
  }

  const headers: Record<string, string> = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": CORS_ALLOWED_METHODS,
    "Access-Control-Allow-Headers": CORS_ALLOWED_HEADERS,
    "Access-Control-Max-Age": String(CORS_MAX_AGE_SECONDS),
    Vary: "Origin",
  };

  return { allowed: true, headers };
}

export function isPreflight(request: { method: string; headers: Headers }): boolean {
  return (
    request.method.toUpperCase() === "OPTIONS" &&
    Boolean(request.headers.get("origin")) &&
    Boolean(request.headers.get("access-control-request-method"))
  );
}
