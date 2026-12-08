/* ============================================================
   In-process limiter.

   Only used in development/test or as an explicitly logged emergency
   fallback for non-sensitive policies. It is NOT a production
   replacement for Redis: it is per-instance and resets on deploy.
   ============================================================ */

import type { RateLimitStore, RateLimitStoreResult } from "./types";

interface MemoryEntry {
  count: number;
  resetAt: number;
}

const MAX_ENTRIES = 20_000;
const state = globalThis as typeof globalThis & {
  __luminaMemoryRateLimit?: Map<string, MemoryEntry>;
};

function store(): Map<string, MemoryEntry> {
  if (!state.__luminaMemoryRateLimit) state.__luminaMemoryRateLimit = new Map();
  return state.__luminaMemoryRateLimit;
}

function prune(now: number): void {
  const map = store();
  if (map.size <= MAX_ENTRIES) return;
  for (const [key, entry] of map) {
    if (entry.resetAt <= now) map.delete(key);
    if (map.size <= MAX_ENTRIES / 2) break;
  }
  // Still oversized (pathological unique-key flood): drop oldest entries.
  if (map.size > MAX_ENTRIES) {
    const excess = map.size - MAX_ENTRIES;
    let removed = 0;
    for (const key of map.keys()) {
      map.delete(key);
      if (++removed >= excess) break;
    }
  }
}

export class MemoryRateLimitStore implements RateLimitStore {
  readonly kind = "memory" as const;

  async consume(key: string, _limit: number, windowMs: number): Promise<RateLimitStoreResult> {
    const now = Date.now();
    let entry = store().get(key);

    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      store().set(key, entry);
      prune(now);
    }

    entry.count += 1;
    return { count: entry.count, ttlMs: Math.max(entry.resetAt - now, 0) };
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async close(): Promise<void> {
    // Shared singleton; intentionally not cleared on close.
  }
}

export function resetMemoryRateLimitStore(): void {
  store().clear();
}
