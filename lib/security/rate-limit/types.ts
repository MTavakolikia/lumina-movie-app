/* ============================================================
   Rate limiting primitives.
   ============================================================ */

export type RateLimitFailureMode = "closed" | "degraded";

export interface RateLimitPolicy {
  /** Stable key used in Redis and logs. */
  name: string;
  /** Requests permitted in the window per identifier. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /**
   * closed: return 503 if Redis is unavailable (auth, expensive work).
   * degraded: apply a conservative in-process limiter and log loudly.
   */
  failureMode: RateLimitFailureMode;
  /** Lower limit used only while distributed storage is unavailable. */
  degradedLimit?: number;
  /** Also consume a process-wide capacity bucket. */
  includeGlobal?: boolean;
}

export interface RateLimitStoreResult {
  count: number;
  ttlMs: number;
}

export interface RateLimitStore {
  readonly kind: "redis" | "memory";
  consume(key: string, limit: number, windowMs: number): Promise<RateLimitStoreResult>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** HTTP status to use when !allowed: 429 for a limit, 503 for a backend failure. */
  status: 200 | 429 | 503;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
  policy: string;
  mode: "redis" | "memory" | "degraded";
  reason?: "limit_exceeded" | "backend_unavailable";
}

export interface EnforceRateLimitOptions {
  policy: RateLimitPolicy | string;
  /** Canonical client IP, or null when the deployment cannot provide one. */
  ip: string | null;
  /** Optional authenticated subject (user id / API key id). */
  subject?: string | null;
  route: string;
  requestId?: string;
  /** Override for tests. */
  store?: RateLimitStore | null;
}
