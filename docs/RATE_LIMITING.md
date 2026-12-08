# Rate limiting

Lumina uses a distributed, Redis-backed rate limiter. It is the primary
application-layer defence against quota exhaustion, request floods and
catalogue-scraping loops. This document explains the algorithm, the policies,
the failure modes and how to tune or extend it.

Source: `lib/security/rate-limit/` — wired into `proxy.ts` (all pages and APIs
except `/api/health`) and `/api/suggest`.

## Why Redis

A per-process counter is trivial to bypass by opening more connections or by
hitting another instance. Production therefore requires `REDIS_URL`. The
in-process limiter exists only for development/test and as a **logged,
conservative fallback** for public page traffic when Redis is unavailable.

## Algorithm

For each dimension, one Lua script runs atomically:

```lua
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
```

This is a fixed-window counter: `INCR` is atomic, the TTL is set on the first
hit, and `PTTL` supplies `Retry-After`/`RateLimit-Reset`. Fixed windows allow a
short burst at a window boundary, which is acceptable for these coarse
policies; it is simple, cheap and predictable under load.

A request is allowed only if **every** dimension is within its limit:

1. **IP bucket** — `${policy}:ip:${hash(ip || "anonymous")}`
2. **Subject bucket** — `${policy}:subject:${hash(subject)}` (reserved for
   future authenticated areas; not used today because there is no auth)
3. **Global bucket** — `global:all:${hash("global")}` for API/search policies,
   shared by all instances and clients

The most restrictive result determines the response. The global bucket is a
capacity guard, not a per-user limit.

## Policies

Definitions live in `lib/security/rate-limit/policies.ts`. Names are stable and
referenced by the proxy and route handlers.

| Name | Limit | Window | Mode | Degraded limit | Scope |
| --- | --- | --- | --- | --- | --- |
| `general-api` | 60 | 1 min | closed | — | Non-search `/api/*` |
| `search-api` | 30 | 1 min | closed | — | `/api/suggest` (+ global) |
| `page-read` | 120 | 1 min | degraded | 30 | HTML pages |
| `search-page` | 30 | 1 min | degraded | 10 | `/search` |
| `details-page` | 60 | 1 min | degraded | 15 | `/movies/<id>`, `/tv/<id>`, `/person/<id>` |
| `mutation` | 30 | 1 min | closed | — | Future `POST`/`PUT`/`PATCH`/`DELETE` |
| `auth` | 5 | 15 min | closed | — | Reserved for future login |
| `password-reset` | 3 | 1 hour | closed | — | Reserved |
| `registration` | 5 | 1 hour | closed | — | Reserved |
| `otp` | 5 | 10 min | closed | — | Reserved |
| `contact` | 5 | 1 hour | closed | — | Reserved for a real contact form |
| `ai` | 5 | 1 min | closed | — | Reserved for AI calls |
| `upload` | 10 | 1 hour | closed | — | Reserved |
| `account` | 10 | 1 min | closed | — | Reserved for account changes |
| `global` | 3000 | 1 min | degraded | 600 | Shared capacity guard |

`/api/health` is intentionally unthrottled so monitoring cannot be locked out.
Nginx/CDN should still rate-limit it at the edge.

### Mode semantics

- **`closed`** — if Redis is missing or a command fails, return **503** and log
  `rate_limit_unavailable` / `rate_limit_backend_failure`. Never run sensitive
  traffic without distributed protection.
- **`degraded`** — if Redis fails, apply `degradedLimit` from the per-instance
  memory store and log `rate_limit_degraded`. This keeps public pages available
  during a Redis outage, at the cost of per-instance enforcement.
- In development/test the memory limiter is used normally.

`RATE_LIMIT_ALLOW_LOCAL_FALLBACK=true` is an emergency override that lets even
`closed` policies use memory. It is off by default in production and should
only be used while consciously accepting weaker protection.

## Client identity

Headers are untrusted by default. `getClientIp()`:

1. Uses `CF-Connecting-IP` only when `TRUST_CF_CONNECTING_IP=true`.
2. Uses `X-Real-IP` only when `TRUST_X_REAL_IP=true`.
3. Otherwise walks `X-Forwarded-For` from the right by `TRUSTED_PROXY_HOPS`.
4. Validates the selected value with `node:net`, canonicalises IPv6 and
   IPv4-mapped addresses, strips a port/brackets and rejects zones.
5. Returns `null` for malformed or missing values → the shared `anonymous`
   bucket. A spoofed header cannot poison another client's bucket, but it can
   force the shared bucket; production startup warns if no source is configured.

Identifiers are hashed with `RATE_LIMIT_SALT` before becoming Redis keys, so
Redis and logs never contain raw IPs. Rotating the salt resets all buckets.

## Response contract

Successful responses from `/api/*` include:

```http
RateLimit-Limit: 30
RateLimit-Remaining: 27
RateLimit-Reset: 42
RateLimit-Policy: search-api
```

Blocked requests return HTTP `429` (or `503` for a backend failure) with
`Retry-After`, `Cache-Control: no-store`, `X-Request-Id`, and a JSON body for
APIs:

```json
{
  "error": { "code": "rate_limited", "message": "Too many requests. Please slow down and try again later." },
  "requestId": "…"
}
```

Document requests receive a short plain-text body instead.

## Configuration

| Variable | Default | Effect |
| --- | --- | --- |
| `REDIS_URL` | — | Enables distributed limiting |
| `RATE_LIMIT_SALT` | `lumina-rate-limit` | Hash salt; set a strong value |
| `TRUSTED_PROXY_HOPS` | `0` | Number of trusted proxies |
| `TRUST_CF_CONNECTING_IP` | `false` | Trust Cloudflare's header |
| `TRUST_X_REAL_IP` | `false` | Trust a proxy's `X-Real-IP` |
| `RATE_LIMIT_ALLOW_LOCAL_FALLBACK` | `true` outside production | Emergency memory fallback for closed policies |

Tune limits from real traffic:

- Watch `rate_limit_exceeded` counts per policy; a high rate may be an attack
  or a limit that is too tight for normal navigation.
- `search-page` and `details-page` are the most expensive paths (several TMDb
  calls); keep them tighter than `page-read`.
- The global bucket protects TMDb quota. Size it as
  `TMDb allowed throughput × safety factor`, not as a per-user limit.
- Keep `degradedLimit` low enough that a single instance cannot exhaust
  upstream capacity on its own.

## Extending

To protect a new route:

1. Add a policy to `RATE_LIMIT_POLICIES` (or reuse one) with an explicit mode.
2. Call `enforceRateLimit({ policy, ip, subject, route, requestId })` in the
   route handler **before** expensive work.
3. On `!allowed`, return `createRateLimitResponse(...)` and log the event.
4. Apply `applyRateLimitHeaders` to successful responses.
5. Add a test covering allow/deny and backend failure for the policy.

Never rely on the proxy alone for authorization or validation; the proxy is a
coarse admission layer, not the security boundary.

## Testing

```bash
npm test -- tests/security/rate-limit.test.ts
```

The suite covers allow/deny boundaries, per-IP isolation, the anonymous bucket,
fail-closed vs degraded selection, response headers and status codes.

Test helpers:

- `resetRateLimitStateForTests()` clears the memory store and cached Redis
  state.
- Pass `store` to `enforceRateLimit` to inject a fake failing store.

## Operational notes

- Redis keys are prefixed `lumina:rl:` and expire automatically.
- A Redis flush or restart temporarily relaxes limits; this is acceptable for
  availability but means counters are not durable.
- The client uses `enableOfflineQueue: false`, a 750 ms command timeout and
  capped reconnect backoff so a dead Redis does not stall requests.
- Redis errors are logged at most once per 10 s, and degraded warnings at most
  once per 60 s, to avoid log floods.
