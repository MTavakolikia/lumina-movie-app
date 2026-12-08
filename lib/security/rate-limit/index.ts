/* ============================================================
   Central rate-limit entry point.

   - Redis-backed in production (shared by every instance).
   - Multiple dimensions per request (IP, subject, global capacity).
   - Explicit failure policy per endpoint category.
   - Standard 429/503 responses with Retry-After.
   ============================================================ */

import { NextResponse } from "next/server";
import { getSecurityConfig, isProduction } from "@/lib/security/config";
import { hashIdentifier } from "@/lib/security/ip-address";
import { logSecurityEvent } from "@/lib/security/logging/security-logger";
import { MemoryRateLimitStore, resetMemoryRateLimitStore } from "./memory";
import { getRateLimitPolicy, RATE_LIMIT_POLICIES } from "./policies";
import { getRedisClient, RedisRateLimitStore } from "./redis";
import type {
  EnforceRateLimitOptions,
  RateLimitDecision,
  RateLimitPolicy,
  RateLimitStore,
} from "./types";

const memoryStore = new MemoryRateLimitStore();
const globalState = globalThis as typeof globalThis & {
  __luminaRedisStore?: RedisRateLimitStore | null;
  __luminaRedisStoreClient?: unknown;
  __luminaLogTimes?: Map<string, number>;
};

/** Prevents a misconfigured deployment from turning every request into a log line. */
function logThrottled(key: string, intervalMs = 60_000): boolean {
  const now = Date.now();
  if (!globalState.__luminaLogTimes) globalState.__luminaLogTimes = new Map();
  const last = globalState.__luminaLogTimes.get(key) ?? 0;
  if (now - last < intervalMs) return false;
  globalState.__luminaLogTimes.set(key, now);
  return true;
}

function resolveRedisStore(): RateLimitStore | null {
  const client = getRedisClient();
  if (!client) return null;
  if (globalState.__luminaRedisStoreClient !== client) {
    globalState.__luminaRedisStore = new RedisRateLimitStore(client);
    globalState.__luminaRedisStoreClient = client;
  }
  return globalState.__luminaRedisStore ?? null;
}

interface Dimension {
  key: string;
  limit: number;
  windowMs: number;
}

/**
 * Chooses the limiter when distributed storage is unavailable.
 * Exported so the fail-closed policy can be unit-tested without
 * depending on NODE_ENV (which bundlers inline).
 */
export function selectFallbackStoreKind(
  production: boolean,
  failureMode: RateLimitPolicy["failureMode"],
  allowLocalFallback: boolean,
): "memory" | "none" {
  if (!production) return "memory";
  if (failureMode === "degraded") return "memory";
  if (allowLocalFallback) return "memory";
  return "none";
}

function keyFor(policy: RateLimitPolicy, dimension: string, value: string, salt: string): string {
  return `lumina:rl:${policy.name}:${dimension}:${hashIdentifier(value, salt)}`;
}

function buildDimensions(
  policy: RateLimitPolicy,
  ip: string | null,
  subject: string | null | undefined,
  salt: string,
): Dimension[] {
  const dimensions: Dimension[] = [
    {
      key: keyFor(policy, "ip", ip ?? "anonymous", salt),
      limit: policy.limit,
      windowMs: policy.windowMs,
    },
  ];

  if (subject) {
    dimensions.push({
      key: keyFor(policy, "subject", subject, salt),
      limit: policy.limit,
      windowMs: policy.windowMs,
    });
  }

  if (policy.includeGlobal) {
    dimensions.push({
      key: keyFor(RATE_LIMIT_POLICIES.global, "all", "global", salt),
      limit: RATE_LIMIT_POLICIES.global.limit,
      windowMs: RATE_LIMIT_POLICIES.global.windowMs,
    });
  }

  return dimensions;
}

function decisionFrom(
  policy: RateLimitPolicy,
  results: Array<{ count: number; ttlMs: number; limit: number }>,
  mode: RateLimitDecision["mode"],
): RateLimitDecision {
  const exceeded = results.filter((result) => result.count > result.limit);
  const remaining = Math.max(
    0,
    ...results.map((result) => Math.max(result.limit - result.count, 0)),
  );
  const ttlMs = Math.max(...results.map((result) => result.ttlMs), 0);
  // Math.max over an empty list returns -Infinity; dimensions is never empty.
  const resetAt = Date.now() + (Number.isFinite(ttlMs) ? ttlMs : policy.windowMs);
  const retryAfterSeconds = Math.max(1, Math.ceil(ttlMs / 1_000));

  return {
    allowed: exceeded.length === 0,
    status: exceeded.length === 0 ? 200 : 429,
    limit: policy.limit,
    remaining,
    resetAt,
    retryAfterSeconds,
    policy: policy.name,
    mode,
    reason: exceeded.length === 0 ? undefined : "limit_exceeded",
  };
}

function backendUnavailable(policy: RateLimitPolicy): RateLimitDecision {
  return {
    allowed: false,
    status: 503,
    limit: policy.limit,
    remaining: 0,
    resetAt: Date.now() + 30_000,
    retryAfterSeconds: 30,
    policy: policy.name,
    mode: "degraded",
    reason: "backend_unavailable",
  };
}

async function consumeAll(
  store: RateLimitStore,
  dimensions: Dimension[],
  windowFor: (dimension: Dimension) => number,
): Promise<Array<{ count: number; ttlMs: number; limit: number }>> {
  return Promise.all(
    dimensions.map(async (dimension) => {
      const result = await store.consume(dimension.key, dimension.limit, windowFor(dimension));
      return { ...result, limit: dimension.limit };
    }),
  );
}

export async function enforceRateLimit(
  options: EnforceRateLimitOptions,
): Promise<RateLimitDecision> {
  const policy = getRateLimitPolicy(options.policy);
  const config = getSecurityConfig();
  const dimensions = buildDimensions(policy, options.ip, options.subject, config.rateLimitSalt);

  let store: RateLimitStore | null;
  if (options.store !== undefined) {
    store = options.store;
  } else {
    store = resolveRedisStore();
    if (!store) {
      const fallback = selectFallbackStoreKind(
        isProduction(),
        policy.failureMode,
        config.allowLocalFallback,
      );
      store = fallback === "memory" ? memoryStore : null;
    }
  }

  if (!store) {
    if (logThrottled("rate_limit_unavailable", 30_000)) {
      logSecurityEvent({
        event: "rate_limit_unavailable",
        level: "error",
        requestId: options.requestId,
        route: options.route,
        policy: policy.name,
        errorCode: "redis_not_configured",
        reason: "Failing closed for a sensitive endpoint.",
      });
    }
    return backendUnavailable(policy);
  }

  if (store.kind === "memory" && isProduction() && logThrottled("rate_limit_degraded", 60_000)) {
    logSecurityEvent({
      event: "rate_limit_degraded",
      level: "warn",
      requestId: options.requestId,
      route: options.route,
      policy: policy.name,
      reason: "Using an in-process limiter; configure REDIS_URL for distributed protection.",
    });
  }

  const effectivePolicy: RateLimitPolicy =
    store.kind === "memory" && isProduction() && policy.degradedLimit
      ? { ...policy, limit: Math.min(policy.limit, policy.degradedLimit) }
      : policy;

  try {
    const results = await consumeAll(store, dimensions, (dimension) => {
      // Global capacity has its own window; other dimensions use the policy.
      return dimension.key.includes(`:${RATE_LIMIT_POLICIES.global.name}:`)
        ? RATE_LIMIT_POLICIES.global.windowMs
        : effectivePolicy.windowMs;
    });

    // Apply the effective (possibly degraded) limit to the local dimensions.
    const limited = results.map((result, index) => ({
      ...result,
      limit:
        dimensions[index]?.key.includes(`:${RATE_LIMIT_POLICIES.global.name}:`)
          ? result.limit
          : effectivePolicy.limit,
    }));

    const decision = decisionFrom(effectivePolicy, limited, store.kind);
    if (!decision.allowed) {
      logSecurityEvent({
        event: "rate_limit_exceeded",
        level: "warn",
        requestId: options.requestId,
        route: options.route,
        policy: policy.name,
        status: 429,
        reason: decision.reason,
      });
    }
    return decision;
  } catch (error) {
    logSecurityEvent({
      event: "rate_limit_backend_failure",
      level: "error",
      requestId: options.requestId,
      route: options.route,
      policy: policy.name,
      errorCode: error instanceof Error ? error.name : "unknown",
      reason: "Rate-limit storage failed.",
    });

    if (policy.failureMode === "closed") return backendUnavailable(policy);

    // Conservative emergency fallback for non-sensitive traffic only.
    try {
      const fallbackPolicy: RateLimitPolicy = {
        ...policy,
        limit: Math.min(policy.limit, policy.degradedLimit ?? 10),
      };
      const fallbackDimensions = buildDimensions(
        fallbackPolicy,
        options.ip,
        options.subject,
        config.rateLimitSalt,
      );
      const results = await consumeAll(
        memoryStore,
        fallbackDimensions,
        () => fallbackPolicy.windowMs,
      );
      const decision = decisionFrom(fallbackPolicy, results, "degraded");
      logSecurityEvent({
        event: "rate_limit_degraded",
        level: "warn",
        requestId: options.requestId,
        route: options.route,
        policy: policy.name,
        reason: "Distributed store failed; using conservative in-process limits.",
      });
      return decision;
    } catch {
      return backendUnavailable(policy);
    }
  }
}

export function rateLimitHeaders(decision: RateLimitDecision): Headers {
  const headers = new Headers();
  headers.set("RateLimit-Limit", String(decision.limit));
  headers.set("RateLimit-Remaining", String(decision.remaining));
  headers.set(
    "RateLimit-Reset",
    String(Math.max(0, Math.ceil((decision.resetAt - Date.now()) / 1_000))),
  );
  headers.set("RateLimit-Policy", decision.policy);
  if (!decision.allowed) {
    headers.set("Retry-After", String(decision.retryAfterSeconds));
  }
  return headers;
}

export function applyRateLimitHeaders(target: Headers, decision: RateLimitDecision): void {
  const headers = rateLimitHeaders(decision);
  headers.forEach((value, key) => target.set(key, value));
}

interface RateLimitResponseOptions {
  requestId: string;
  /** JSON for API responses, plain text for document requests. */
  json: boolean;
}

export function createRateLimitResponse(
  decision: RateLimitDecision,
  options: RateLimitResponseOptions,
): NextResponse {
  const headers = rateLimitHeaders(decision);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Request-Id", options.requestId);

  const code = decision.status === 503 ? "service_unavailable" : "rate_limited";
  const message =
    decision.status === 503
      ? "This service is temporarily unavailable. Please try again shortly."
      : "Too many requests. Please slow down and try again later.";

  if (options.json) {
    headers.set("Content-Type", "application/json; charset=utf-8");
    return NextResponse.json(
      { error: { code, message }, requestId: options.requestId },
      { status: decision.status, headers },
    );
  }

  headers.set("Content-Type", "text/plain; charset=utf-8");
  return new NextResponse(message, { status: decision.status, headers });
}

export interface RateLimitHealth {
  backend: "redis" | "memory" | "degraded" | "unavailable";
  distributed: boolean;
  /** Whether closed policies can currently be served at all. */
  sensitiveEndpoints: "ok" | "degraded" | "closed";
}

export async function checkRateLimitHealth(): Promise<RateLimitHealth> {
  const config = getSecurityConfig();
  const redis = resolveRedisStore();

  if (redis) {
    const alive = await Promise.race([
      redis.ping(),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
    ]);
    return alive
      ? { backend: "redis", distributed: true, sensitiveEndpoints: "ok" }
      : { backend: "unavailable", distributed: false, sensitiveEndpoints: "closed" };
  }

  if (config.redisUrl) {
    return { backend: "unavailable", distributed: false, sensitiveEndpoints: "closed" };
  }

  // Without Redis, production still serves public pages through the
  // conservative in-process limiter, but sensitive endpoints fail closed
  // unless the operator explicitly opted into the local fallback.
  return {
    backend: isProduction() ? "degraded" : "memory",
    distributed: false,
    sensitiveEndpoints: !isProduction()
      ? "ok"
      : config.allowLocalFallback
        ? "degraded"
        : "closed",
  };
}

/** Test helper: clears local counters and forgets cached Redis state. */
export function resetRateLimitStateForTests(): void {
  resetMemoryRateLimitStore();
  globalState.__luminaRedisStore = null;
  globalState.__luminaRedisStoreClient = undefined;
}

export { RATE_LIMIT_POLICIES, getRateLimitPolicy };
export type {
  EnforceRateLimitOptions,
  RateLimitDecision,
  RateLimitPolicy,
  RateLimitStore,
} from "./types";
