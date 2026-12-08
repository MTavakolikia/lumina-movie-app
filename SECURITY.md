# Security model

Lumina is a **read-only movie catalogue**. It renders data from TMDb and keeps
the watchlist and search history in the visitor's browser. There are no user
accounts, no cookies, no database, no uploads and no server-side mutations.

This document describes what is protected, how it is implemented, and which
risks remain. The findings that led to this design are recorded in
[`SECURITY_AUDIT.md`](./SECURITY_AUDIT.md). Deployment hardening (Redis, Nginx,
CDN) is in [`SECURITY_DEPLOYMENT.md`](./SECURITY_DEPLOYMENT.md). Rate-limit
internals are in [`docs/RATE_LIMITING.md`](./docs/RATE_LIMITING.md).

## Trust boundaries

| Boundary | Trusted | Must be treated as hostile |
| --- | --- | --- |
| Browser → Next.js | The deployed application origin only | URLs, query strings, headers, bodies, `Origin`, `X-Forwarded-For` unless a trusted proxy is configured |
| Next.js → TMDb | The configured HTTPS API origin | Every field in the TMDb response (titles, overviews, URLs, image paths, video keys) |
| Next.js → Redis | The configured `REDIS_URL` | — (configuration is operator-controlled) |
| Browser storage | Nothing | `localStorage` can be edited by the user or an attacker with script execution |

## Controls implemented

### 1. Request admission (`proxy.ts`)

Every non-static request passes through `proxy.ts` before rendering:

- **Correlation id.** A fresh UUID is generated for every request, written to
  `X-Request-Id` (request and response) and included in security logs.
- **URL budget.** Requests whose full URL exceeds `MAX_URL_LENGTH` (2048 by
  default) are rejected with `414`.
- **Header budget.** Header names and values larger than `MAX_HEADER_BYTES`
  (16 KiB) are rejected with `431`.
- **Query budget.** More than `MAX_QUERY_PARAMS` (24) parameters, keys longer
  than 64 characters, or values longer than `MAX_QUERY_VALUE_LENGTH` (512) are
  rejected with `400`.
- **Declared body budget.** Unsafe requests with `Content-Length` above
  `MAX_API_BODY_BYTES` / `MAX_MUTATION_BODY_BYTES` are rejected with `413`
  before a body is read.
- **Origin checks (CSRF).** Every `POST`, `PUT`, `PATCH` and `DELETE` must carry
  a valid `Origin` that matches a trusted origin or the request host, and must
  not be marked `Sec-Fetch-Site: cross-site`. Requests without an `Origin` are
  rejected with `403`. This protects future Server Actions and API writes even
  though the current application has no mutations.
- **CORS.** `/api/*` only returns `Access-Control-Allow-Origin` for origins in
  `CORS_ALLOWED_ORIGINS`. There is no wildcard and no credentials mode.
- **Rate limiting.** Per-endpoint policies with Redis-backed counters (see
  below). `429` responses include `RateLimit-*` and `Retry-After`; backend
  failures on sensitive endpoints return `503`.

Static assets and `/_next/image` are excluded from the proxy matcher for
latency reasons; they are covered by edge/CDN limits described in the
deployment guide.

### 2. Distributed rate limiting (`lib/security/rate-limit/`)

- **Redis is the production store.** A single lazily-created `ioredis` client
  uses an atomic `INCR` + `PEXPIRE` Lua script, so counters are shared by every
  instance and survive restarts.
- **Multiple dimensions.** Each protected request consumes an IP bucket, an
  optional subject bucket (reserved for future authenticated areas) and, for
  API/search, a shared global capacity bucket.
- **Endpoint-specific policies.** Page reads, search pages, details pages,
  general API, search API, authentication, password reset, registration, OTP,
  contact, upload, AI and account policies are defined in
  `lib/security/rate-limit/policies.ts`. Unknown policy names fail closed with
  a tight limit.
- **Failure behaviour.**
  - Sensitive policies (`closed`): if Redis is not configured or a command
    fails, the request is rejected with `503` and a security event is logged.
    Protection is never silently disabled.
  - Public page policies (`degraded`): if Redis fails, a conservative
    per-instance limiter applies (`degradedLimit`) and a warning is logged. In
    production, running without Redis therefore keeps the catalogue available
    while search/API traffic fails closed.
  - Development/test may use the in-process limiter freely.
- **Secure client identity.** `X-Forwarded-For` is ignored unless
  `TRUSTED_PROXY_HOPS` is set; the correct hop is selected from the right and
  validated with `node:net`. `CF-Connecting-IP` / `X-Real-IP` are opt-in. IPs
  are canonicalised (including IPv4-mapped IPv6) and hashed with
  `RATE_LIMIT_SALT` before becoming Redis keys or log fields. Malformed chains
  resolve to `null` and use a shared anonymous bucket, so a spoofed header
  cannot poison a victim's bucket.
- **Log throttling.** Redis errors and degraded-mode warnings are rate-limited
  in the logger so an outage cannot cause a log flood.

### 3. Security headers and CSP (`next.config.ts`, `lib/security/headers.ts`)

All responses receive:

- `Content-Security-Policy` with `default-src 'self'`, `object-src 'none'`,
  `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`, an
  explicit image/connect/frame allow-list (TMDb, YouTube nocookie, Google Maps)
  and `upgrade-insecure-requests` in production.
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: strict-origin-when-cross-origin`,
  `Cross-Origin-Opener-Policy: same-origin`,
  `Cross-Origin-Resource-Policy: same-origin`, `Origin-Agent-Cluster: ?1`,
  `X-DNS-Prefetch-Control: off`,
  `X-Permitted-Cross-Domain-Policies: none`, `X-XSS-Protection: 0` and a
  restrictive `Permissions-Policy`.
- `Strict-Transport-Security: max-age=63072000; includeSubDomains` in
  production (without `preload`, which is a one-way commitment).

`poweredByHeader` is disabled. `serverActions.bodySizeLimit` is `256kb`.
Remote images are limited to `image.tmdb.org` (plus a development-only local
mock), SVG optimisation is disabled, redirects are disabled and the local-IP
permission is development-only.

#### CSP trade-off: no nonce

The CSP uses `script-src 'self' 'unsafe-inline'` and does **not** use a nonce.
Next.js emits per-page inline bootstrap/hydration scripts, and this app relies
on ISR/CDN caching for availability and DoS headroom. A nonce would force every
page to render dynamically, removing the cache and increasing origin load
during exactly the traffic spikes an attacker controls.

Compensating controls: all TMDb values are rendered through React escaping;
the only `dangerouslySetInnerHTML` is the static, constant theme bootstrap in
`app/layout.tsx` (no user data); external URLs are validated
([`lib/security/sanitization.ts`](./lib/security/sanitization.ts)).
If you need a strict nonce-based CSP, remove ISR (`export const revalidate`)
and accept fully dynamic rendering; see the deployment guide for the pattern.

### 4. Input validation and output sanitisation

- **Search/query input.** `sanitizeSearchQuery` removes control characters,
  collapses whitespace and caps length at 80; page numbers are clamped to
  `1..500`; ids must be positive 32-bit integers; media types, sort orders,
  genres, languages, ratings and runtimes are allow-listed (`lib/browse.ts`,
  `lib/params.ts`).
- **API validation.** `/api/suggest` validates with Zod
  (`lib/security/validation.ts`) after the proxy's budgets, and returns
  sanitised `400` errors.
- **External URLs.** `safeHttpUrl` rejects `javascript:`, `data:`, `vbscript:`,
  credentials, control characters and overlong values, and supports host
  allow-lists. Homepage links, review links and IMDb ids are re-validated at
  render time even though the service also sanitises them.
- **Image paths.** `safeImagePath` accepts only a single absolute path with a
  restricted character set; traversal, protocol-relative values and query
  strings are rejected.
- **YouTube keys.** `safeYoutubeKey` restricts trailer ids to YouTube's
  alphabet before they are interpolated into the nocookie embed URL.
- **Browser storage.** Watchlist and search-history entries are structurally
  validated on read, re-sanitised on write, and capped (500 watchlist entries,
  30 history entries). Corrupt JSON is discarded.
- **Upstream TMDb payloads.** Response size is capped (4 MB), lists are capped
  at 40 items, casts at 24, crew at 40, reviews at 20 and overviews/review
  bodies at 5k/20k characters. Unknown fields are dropped during normalisation.

### 5. Resource-exhaustion protections

- Bounded outbound concurrency (`TMDB_MAX_CONCURRENT`, default 16) with a
  bounded queue and timeout; queue overflow fails fast instead of growing.
- Single-flight de-duplication and a 60 s TTL cache for identical TMDb reads,
  capped at 200 entries.
- 8 s TMDb request timeout, no redirects, 4 MB response cap.
- Proxy URL/header/query/body budgets and per-endpoint rate limits.
- In-process limiter map is capped at 20k keys and pruned.

### 6. Error handling and logging

- Public errors contain only a stable code, a generic message and the request
  id. Stack traces, upstream bodies and Redis details never reach the client.
- Security events are single-line JSON with a request id, route (query string
  stripped), method, status, policy and a salted actor hash — never raw IPs,
  cookies, tokens or bodies. Redis outages and degraded limiter mode emit
  `error`/`warn` events suitable for alerting.
- `/api/health` reports `ok`/`degraded`, the limiter backend and whether
  sensitive endpoints are closed. It always returns HTTP 200 so an outage does
  not remove every instance from a load balancer.

## Secrets

- The TMDb token is read only through `process.env.TMDB_API_TOKEN` in
  server-only modules. It is never prefixed with `NEXT_PUBLIC_`.
- The old `NEXT_PUBLIC_TMDB_API_TOKEN` variable is no longer read. If it was
  ever deployed with that name, **rotate the token**: the prefix inlines the
  value into client bundles. The startup check warns if it is still set.
- Redis credentials live in `REDIS_URL`; TLS is validated by Node's CA store
  for `rediss://`.
- `.env*` files are git-ignored. Use the host's secret manager in production.

## Out of scope / non-goals

- There is no authentication or authorization model because there are no
  privileged operations. Do not add one without adding tests and a threat
  model.
- The watchlist is deliberately local-only; it is not a security boundary and
  can be modified by the user.
- TMDb is a third-party trust dependency. A compromised TMDb response is
  treated as hostile input, but the catalogue's accuracy is not guaranteed.
- Edge infrastructure (WAF, TLS termination, DDoS scrubbing) is the operator's
  responsibility; recommended configuration is in the deployment guide.

## Reporting a vulnerability

Do not open a public issue for a suspected vulnerability. Contact the
maintainer privately with reproduction steps, affected version/commit and
impact. Please allow time for a fix before disclosure.
