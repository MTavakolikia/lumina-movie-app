/* ============================================================
   Origin / CSRF validation for state-changing requests.

   There are no cookie-authenticated mutations today, but Server
   Actions and future route handlers must never rely on the browser
   alone. Browsers send `Origin` on cross-origin POSTs; requests
   without one are rejected for unsafe methods.
   ============================================================ */

import type { SecurityConfig } from "@/lib/security/config";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase());
}

function parseOrigin(value: string | null): URL | null {
  if (!value || value === "null") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Returns true when a mutation may proceed. Checks, in order:
 * configured trusted origins, same-host fallback, and Sec-Fetch-Site.
 */
export function isTrustedMutationOrigin(request: {
  method: string;
  headers: Headers;
}, config: SecurityConfig): boolean {
  if (isSafeMethod(request.method)) return true;

  const origin = parseOrigin(request.headers.get("origin"));
  if (!origin) return false;

  const normalised = origin.origin;
  if (config.trustedOrigins.includes(normalised)) return true;

  const host = request.headers.get("host")?.trim().toLowerCase();
  if (!host) return false;
  if (origin.host.toLowerCase() !== host) return false;

  // Production must never accept a plaintext same-host origin.
  const production = process.env.NODE_ENV === "production";
  if (production && origin.protocol !== "https:") return false;
  if (!production && !["http:", "https:"].includes(origin.protocol)) return false;

  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite === "cross-site") return false;

  return true;
}

export function describeOrigin(value: string | null): string {
  const origin = parseOrigin(value);
  return origin ? origin.origin : "invalid";
}
