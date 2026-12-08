/* ============================================================
   Endpoint policies.

   These are intentionally category-based, not one global limit.
   Tune the numbers from real traffic data; the names are referenced by
   the proxy and by route handlers, so keep them stable.
   ============================================================ */

import type { RateLimitPolicy } from "./types";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const RATE_LIMIT_POLICIES = {
  /** Public read-only API (non-search). */
  generalApi: {
    name: "general-api",
    limit: 60,
    windowMs: MINUTE,
    failureMode: "closed",
    includeGlobal: true,
  },
  /** Expensive search / autocomplete proxy. */
  searchApi: {
    name: "search-api",
    limit: 30,
    windowMs: MINUTE,
    failureMode: "closed",
    includeGlobal: true,
  },
  /** HTML page reads; prevents simple page-flood loops. */
  pageRead: {
    name: "page-read",
    limit: 120,
    windowMs: MINUTE,
    failureMode: "degraded",
    degradedLimit: 30,
  },
  /** Search pages fan out to TMDb. */
  searchPage: {
    name: "search-page",
    limit: 30,
    windowMs: MINUTE,
    failureMode: "degraded",
    degradedLimit: 10,
  },
  /** Detail pages with several upstream calls. */
  detailsPage: {
    name: "details-page",
    limit: 60,
    windowMs: MINUTE,
    failureMode: "degraded",
    degradedLimit: 15,
  },
  /** State-changing requests (Server Actions, future API writes). */
  mutation: {
    name: "mutation",
    limit: 30,
    windowMs: MINUTE,
    failureMode: "closed",
  },
  /** Authentication attempts (reserved for future auth routes). */
  auth: {
    name: "auth",
    limit: 5,
    windowMs: 15 * MINUTE,
    failureMode: "closed",
  },
  passwordReset: {
    name: "password-reset",
    limit: 3,
    windowMs: HOUR,
    failureMode: "closed",
  },
  registration: {
    name: "registration",
    limit: 5,
    windowMs: HOUR,
    failureMode: "closed",
  },
  otp: {
    name: "otp",
    limit: 5,
    windowMs: 10 * MINUTE,
    failureMode: "closed",
  },
  contact: {
    name: "contact",
    limit: 5,
    windowMs: HOUR,
    failureMode: "closed",
  },
  ai: {
    name: "ai",
    limit: 5,
    windowMs: MINUTE,
    failureMode: "closed",
  },
  upload: {
    name: "upload",
    limit: 10,
    windowMs: HOUR,
    failureMode: "closed",
  },
  account: {
    name: "account",
    limit: 10,
    windowMs: MINUTE,
    failureMode: "closed",
  },
  /** Application-wide capacity guard (all instances share the key). */
  global: {
    name: "global",
    limit: 3_000,
    windowMs: MINUTE,
    failureMode: "degraded",
    degradedLimit: 600,
  },
} as const satisfies Record<string, RateLimitPolicy>;

export type RateLimitPolicyName = keyof typeof RATE_LIMIT_POLICIES;

export function getRateLimitPolicy(policy: RateLimitPolicy | string): RateLimitPolicy {
  if (typeof policy !== "string") return policy;
  const resolved = (RATE_LIMIT_POLICIES as Record<string, RateLimitPolicy>)[policy];
  if (!resolved) {
    // Unknown policy is a programming error; fail closed with a tight limit.
    return {
      name: `unknown:${policy}`,
      limit: 10,
      windowMs: MINUTE,
      failureMode: "closed",
    };
  }
  return resolved;
}
