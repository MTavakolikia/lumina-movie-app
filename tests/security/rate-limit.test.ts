import { afterEach, describe, expect, it } from "vitest";
import {
  RATE_LIMIT_POLICIES,
  checkRateLimitHealth,
  createRateLimitResponse,
  enforceRateLimit,
  getRateLimitPolicy,
  rateLimitHeaders,
  resetRateLimitStateForTests,
  selectFallbackStoreKind,
  type RateLimitStore,
} from "@/lib/security/rate-limit";

afterEach(() => {
  resetRateLimitStateForTests();
});

function failingStore(): RateLimitStore {
  return {
    kind: "redis",
    consume: async () => {
      throw new Error("redis down");
    },
    ping: async () => false,
    close: async () => undefined,
  };
}

describe("policies", () => {
  it("resolves named policies", () => {
    expect(getRateLimitPolicy("searchApi").limit).toBe(RATE_LIMIT_POLICIES.searchApi.limit);
  });

  it("fails closed with a tight limit for unknown policy names", () => {
    const policy = getRateLimitPolicy("does-not-exist");
    expect(policy.failureMode).toBe("closed");
    expect(policy.limit).toBe(10);
  });
});

describe("enforceRateLimit (local store)", () => {
  it("allows requests up to the limit and blocks afterwards", async () => {
    const options = {
      policy: "auth" as const,
      ip: "203.0.113.7",
      route: "/api/test",
      requestId: "req-test",
    };

    for (let i = 0; i < RATE_LIMIT_POLICIES.auth.limit; i += 1) {
      const decision = await enforceRateLimit(options);
      expect(decision.allowed).toBe(true);
      expect(decision.status).toBe(200);
      expect(decision.mode).toBe("memory");
    }

    const blocked = await enforceRateLimit(options);
    expect(blocked.allowed).toBe(false);
    expect(blocked.status).toBe(429);
    expect(blocked.reason).toBe("limit_exceeded");
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("tracks separate buckets per IP", async () => {
    const base = { policy: "auth" as const, route: "/api/test" };
    for (let i = 0; i < RATE_LIMIT_POLICIES.auth.limit; i += 1) {
      await enforceRateLimit({ ...base, ip: "203.0.113.7" });
    }
    const other = await enforceRateLimit({ ...base, ip: "198.51.100.9" });
    expect(other.allowed).toBe(true);
  });

  it("uses a shared anonymous bucket when the IP is unknown", async () => {
    const base = { policy: "auth" as const, route: "/api/test", ip: null };
    for (let i = 0; i < RATE_LIMIT_POLICIES.auth.limit; i += 1) {
      await enforceRateLimit(base);
    }
    expect((await enforceRateLimit(base)).allowed).toBe(false);
  });

  it("fails closed when a sensitive policy's backend is unavailable", async () => {
    const decision = await enforceRateLimit({
      policy: "searchApi",
      ip: "203.0.113.7",
      route: "/api/suggest",
      store: failingStore(),
    });
    expect(decision.allowed).toBe(false);
    expect(decision.status).toBe(503);
    expect(decision.reason).toBe("backend_unavailable");
    expect(decision.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("degrades conservatively for non-sensitive policies", async () => {
    const decision = await enforceRateLimit({
      policy: "pageRead",
      ip: "203.0.113.7",
      route: "/movies/1",
      store: failingStore(),
    });
    expect(decision.allowed).toBe(true);
    expect(decision.mode).toBe("degraded");
    expect(decision.limit).toBeLessThanOrEqual(RATE_LIMIT_POLICIES.pageRead.degradedLimit ?? 10);
  });
});

describe("fallback selection without distributed storage", () => {
  it("uses memory in development and test", () => {
    expect(selectFallbackStoreKind(false, "closed", false)).toBe("memory");
  });

  it("uses the conservative memory limiter for degraded policies in production", () => {
    expect(selectFallbackStoreKind(true, "degraded", false)).toBe("memory");
  });

  it("fails closed for sensitive policies in production", () => {
    expect(selectFallbackStoreKind(true, "closed", false)).toBe("none");
  });

  it("honours an explicit operator opt-in", () => {
    expect(selectFallbackStoreKind(true, "closed", true)).toBe("memory");
  });
});

describe("rate-limit responses", () => {
  it("emits standard headers", async () => {
    const decision = await enforceRateLimit({
      policy: "auth",
      ip: "203.0.113.7",
      route: "/api/test",
    });
    const headers = rateLimitHeaders(decision);
    expect(headers.get("RateLimit-Limit")).toBe(String(RATE_LIMIT_POLICIES.auth.limit));
    expect(headers.get("RateLimit-Remaining")).not.toBeNull();
    expect(headers.get("RateLimit-Reset")).not.toBeNull();
    expect(headers.get("RateLimit-Policy")).toBe("auth");
  });

  it("returns JSON with Retry-After when blocked", async () => {
    const options = {
      policy: "auth" as const,
      ip: "203.0.113.7",
      route: "/api/test",
      requestId: "req-123",
    };
    for (let i = 0; i <= RATE_LIMIT_POLICIES.auth.limit; i += 1) {
      await enforceRateLimit(options);
    }
    const decision = await enforceRateLimit(options);
    const response = createRateLimitResponse(decision, { requestId: "req-123", json: true });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).not.toBeNull();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = (await response.json()) as { error: { code: string }; requestId: string };
    expect(body.error.code).toBe("rate_limited");
    expect(body.requestId).toBe("req-123");
  });

  it("reports degraded health without Redis in test", async () => {
    const health = await checkRateLimitHealth();
    expect(health.distributed).toBe(false);
    expect(["memory", "degraded", "unavailable"]).toContain(health.backend);
    expect(health.sensitiveEndpoints).toBe("ok");
  });
});
