/* ============================================================
   Redis connection for distributed rate limiting.

   A single lazily-created ioredis client is shared by the proxy and
   route handlers. Connections are intentionally impatient: a slow or
   dead Redis must not turn into a slow or dead web process.
   ============================================================ */

import Redis from "ioredis";
import { getSecurityConfig } from "@/lib/security/config";
import { logSecurityEvent } from "@/lib/security/logging/security-logger";
import type { RateLimitStore, RateLimitStoreResult } from "./types";

const CONSUME_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`;

const globalState = globalThis as typeof globalThis & {
  __luminaRedisClient?: Redis | null;
  __luminaRedisLastErrorAt?: number;
};

function validRedisUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "redis:" || url.protocol === "rediss:";
  } catch {
    return false;
  }
}

export function getRedisClient(): Redis | null {
  const url = getSecurityConfig().redisUrl;
  if (!url) return null;

  if (!validRedisUrl(url)) {
    logSecurityEvent({
      event: "rate_limit_redis_invalid_url",
      level: "error",
      reason: "REDIS_URL must use redis:// or rediss://",
    });
    return null;
  }

  if (globalState.__luminaRedisClient !== undefined) return globalState.__luminaRedisClient;

  const client = new Redis(url, {
    // Never queue commands indefinitely while disconnected.
    enableOfflineQueue: false,
    enableReadyCheck: true,
    lazyConnect: false,
    connectTimeout: 1_000,
    commandTimeout: 750,
    maxRetriesPerRequest: 1,
    // Reconnect with capped backoff; the limiter fails closed/degraded
    // while the connection is down.
    retryStrategy(times: number): number {
      return Math.min(times * 200, 3_000);
    },
  });

  client.on("error", (error: Error) => {
    const now = Date.now();
    const last = globalState.__luminaRedisLastErrorAt ?? 0;
    // Avoid a log flood while Redis is flapping.
    if (now - last < 10_000) return;
    globalState.__luminaRedisLastErrorAt = now;
    logSecurityEvent({
      event: "rate_limit_redis_error",
      level: "error",
      errorCode: error.name,
      reason: "Distributed rate-limit storage is unreachable.",
    });
  });

  client.on("ready", () => {
    logSecurityEvent({ event: "rate_limit_redis_ready", level: "info" });
  });

  globalState.__luminaRedisClient = client;
  return client;
}

export class RedisRateLimitStore implements RateLimitStore {
  readonly kind = "redis" as const;

  constructor(private readonly client: Redis) {}

  async consume(key: string, _limit: number, windowMs: number): Promise<RateLimitStoreResult> {
    const result = await this.client.eval(CONSUME_SCRIPT, 1, key, String(windowMs));
    if (!Array.isArray(result) || result.length < 2) {
      throw new Error("Unexpected Redis rate-limit response");
    }
    const count = Number(result[0]);
    const ttlMs = Number(result[1]);
    if (!Number.isFinite(count) || !Number.isFinite(ttlMs)) {
      throw new Error("Malformed Redis rate-limit response");
    }
    return { count, ttlMs: Math.max(ttlMs, 0) };
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.client.ping()) === "PONG";
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.client.quit().catch(() => undefined);
  }
}

/** Test/HMR helper — closes and forgets the singleton. */
export async function resetRedisClient(): Promise<void> {
  const client = globalState.__luminaRedisClient;
  globalState.__luminaRedisClient = undefined;
  globalState.__luminaRedisLastErrorAt = undefined;
  if (client) await client.quit().catch(() => undefined);
}
