# Security audit — Lumina movie app

- **Date:** 2026-12-08
- **Scope:** the Next.js application in this repository (all routes, the TMDb
  service, client components, configuration, dependencies, build/deploy
  configuration)
- **Runtime audited:** Next.js 16.4.6, React 19.3.1, Node.js 22.17.1,
  npm 11.19.1
- **Method:** manual code review, configuration review, dependency audit
  (`npm audit`), runtime behaviour checks, and a new automated security test
  suite (71 tests).

## Executive summary

The application is a read-only catalogue with no authentication, database,
server actions, uploads or state-changing endpoints. The watchlist and search
history are stored in `localStorage`, so the classic authenticated-application
risks (IDOR, broken access control on user records, CSRF against sessions,
stored XSS via profiles) do not currently exist.

The audit found **one high-impact secret-exposure issue, one high-impact
availability issue, and several medium/low hardening gaps**. All findings have
been fixed in code. No production dependency vulnerabilities remain and the
full dependency tree now reports zero known vulnerabilities.

The most important operational follow-up is **rotating the TMDb token**
(section F-01), because it was previously referenced through a
`NEXT_PUBLIC_`-prefixed variable.

## Findings

| ID | Severity | Finding | Status |
| --- | --- | --- | --- |
| F-01 | High | TMDb credential exposed through a `NEXT_PUBLIC_` variable | Fixed; rotate token |
| F-02 | High | No rate limiting or abuse protection on pages/API | Fixed (Redis, per-policy) |
| F-03 | Medium | No CSP or security headers | Fixed |
| F-04 | Medium | External URLs from TMDb rendered into `href` without validation | Fixed |
| F-05 | Medium | Image optimiser allowed loopback/private IPs in production | Fixed (dev-only) |
| F-06 | Medium | No upstream concurrency, de-duplication or payload caps | Fixed |
| F-07 | Medium | Unbounded URL/header/query/body input | Fixed (proxy budgets) |
| F-08 | Low | `localStorage` data trusted without structural validation | Fixed |
| F-09 | Low | No CSRF/origin protection for future mutations | Fixed (preventive) |
| F-10 | Low | No explicit CORS policy | Fixed |
| F-11 | Low | Silent/oversharing error paths | Fixed (sanitised errors) |
| F-12 | Low | No correlation IDs, health endpoint or security logs | Fixed |
| F-13 | Low | Vulnerable dev-only transitive dependencies | Fixed (`npm audit fix`) |
| F-14 | Info | No auth/authorization surface; not a gap, but a constraint | Documented |

---

### F-01 — TMDb credential exposed through a `NEXT_PUBLIC_` variable

**Severity:** High

**Evidence.** The service read `process.env.NEXT_PUBLIC_TMDB_API_TOKEN`. Any
variable with the `NEXT_PUBLIC_` prefix is inlined by Next.js into client
bundles when referenced. Even though the service was server-side, the naming
convention and the local `.env` files made accidental client exposure very
likely, and rotating the token later would not remove copies already shipped to
browsers.

**Impact.** A leaked TMDb token lets anyone issue requests against the
operator's TMDb quota, potentially exhausting the rate limit and impersonating
the application to TMDb.

**Fix.**

- The service now reads `TMDB_API_TOKEN` only (`services/tmdb.ts`).
- `NEXT_PUBLIC_TMDB_API_TOKEN` is no longer read anywhere.
- `validateSecurityConfig()` warns at startup if the public-prefixed variable is
  present.
- `.env`, `.env.local` and the README were cleaned up; `.env.example`
  documents the server-only name.

**Required follow-up.** Rotate the token in the TMDb dashboard, then update the
deployment secret. Treat the old value as compromised. Also purge any deployed
client bundles built before this change (or invalidate the CDN).

---

### F-02 — No rate limiting or abuse protection

**Severity:** High

**Evidence.** Every page and `/api/suggest` could be requested without limit.
Each search/details page fans out to TMDb, so a small number of clients could
exhaust the TMDb quota or the Node process.

**Impact.** Denial of service, quota exhaustion, cost amplification and a
degraded catalogue for legitimate visitors.

**Fix.** Added a distributed limiter (`lib/security/rate-limit/`) wired into
`proxy.ts` and `/api/suggest`:

- Redis-backed atomic counters shared across instances; no production reliance
  on per-instance memory.
- Per-policy limits with multiple dimensions (IP, optional subject, global
  capacity).
- Sensitive policies fail closed (`503`) when Redis is unavailable; public page
  policies degrade to a conservative local limit and log loudly.
- Standard `RateLimit-*` headers, HTTP `429` and `Retry-After`.
- Trusted-proxy-only IP extraction with canonicalisation and salted hashing.
- Log throttling to prevent outage-driven log floods.

Details and tuning guidance: [`docs/RATE_LIMITING.md`](./docs/RATE_LIMITING.md).

---

### F-03 — Missing CSP and security headers

**Severity:** Medium

**Evidence.** Responses had no CSP, HSTS, frame protection, referrer policy,
permissions policy or cross-origin isolation headers.

**Impact.** No defence-in-depth against injected script, framing/clickjacking,
referrer leakage or protocol downgrade.

**Fix.** Added `lib/security/headers.ts` and applied it to every response via
`next.config.ts`:

- CSP with a strict default, `object-src 'none'`, `base-uri 'self'`,
  `frame-ancestors 'none'`, explicit TMDb/YouTube/Google Maps sources and
  production `upgrade-insecure-requests`.
- `X-Content-Type-Options`, `X-Frame-Options: DENY`, strict referrer policy,
  restrictive permissions policy, COOP/CORP, origin-agent-cluster,
  DNS-prefetch off, cross-domain policies none.
- HSTS in production (without `preload`).
- `poweredByHeader: false`.

**Trade-off.** `script-src` includes `'unsafe-inline'` instead of a nonce to
preserve ISR/CDN caching. Compensating controls: React escaping everywhere, a
single static `dangerouslySetInnerHTML` theme bootstrap with no user data,
validated external URLs, and no other inline scripts. The nonce upgrade path is
documented in `SECURITY.md` and `SECURITY_DEPLOYMENT.md`.

---

### F-04 — Unvalidated external URLs rendered into `href`

**Severity:** Medium

**Evidence.** `DetailsActions` used `href={homepage}` directly from the TMDb
payload, `ReviewList` used `review.url`, and the trailer modal interpolated
`video.key` into the YouTube embed URL.

**Impact.** A malicious or compromised upstream payload could produce
`javascript:`/`data:` links (script execution on click) or inject additional
URL path/query segments into the iframe.

**Fix.**

- `lib/security/sanitization.ts` provides `safeHttpUrl` (scheme, credentials,
  control characters, length, optional host allow-list), `safeImagePath`,
  `safeYoutubeKey`, `safeImdbId` and `safeLanguageCode`.
- URL sanitisation is applied in the TMDb normaliser **and** re-applied at
  render time (defence in depth) in `DetailsActions`, `ReviewList` and
  `TrailerModal`.
- `tmdbImage` rejects unsafe image paths and validates the configured mirror.

---

### F-05 — Image optimiser allowed loopback/private IPs in production

**Severity:** Medium

**Evidence.** `dangerouslyAllowLocalIP: true` was enabled unconditionally to
support the local TMDb mock, and redirects were not disabled.

**Impact.** In production this would allow the image optimiser to fetch
loopback/private-range URLs, a server-side request forgery (SSRF) primitive
against internal services.

**Fix.**

- `dangerouslyAllowLocalIP` is now `NODE_ENV !== "production"`.
- `maximumRedirects: 0`, `dangerouslyAllowSVG: false`, `qualities` restricted,
  `remotePatterns` limited to `https://image.tmdb.org/t/p/**` plus explicit
  development-only local patterns.
- Image paths are validated before URL construction.

---

### F-06 — No upstream concurrency, de-duplication or payload caps

**Severity:** Medium

**Evidence.** Every request created a new TMDb HTTP call with a 12 s timeout and
no response-size limit. Identical concurrent requests were not coalesced and
the in-memory cache could grow to an arbitrary size.

**Impact.** A burst of unique or identical requests could exhaust sockets,
memory or the TMDb quota; a slow upstream could tie up the Node process.

**Fix.** `services/tmdb.ts` now enforces:

- Bounded concurrency (`TMDB_MAX_CONCURRENT`, default 16) with a bounded queue
  and timeout; queue overflow fails fast.
- Single-flight de-duplication for identical in-flight reads.
- 60 s TTL cache capped at 200 entries.
- 8 s timeout, `maxRedirects: 0`, 4 MB response cap.
- Strict validation of the configured API base URL (HTTPS unless localhost in
  development).
- List/detail payload truncation and normalisation.

---

### F-07 — Unbounded URL, header, query and body input

**Severity:** Medium

**Evidence.** No explicit limits on URL length, header size, query parameter
count/value length or declared body size.

**Impact.** Memory/CPU exhaustion through oversized requests, and pathological
query strings forwarded to TMDb.

**Fix.** `proxy.ts` enforces configurable budgets and returns `414`, `431`,
`400` or `413` before rendering or reading a body. `serverActions.bodySizeLimit`
is `256kb`. Nginx/CDN body limits are documented as the authoritative control
because `Content-Length` can be absent with chunked encoding.

---

### F-08 — `localStorage` data trusted without structural validation

**Severity:** Low

**Evidence.** The watchlist parser only checked that `id` was a number; search
history accepted arbitrary strings.

**Impact.** A user/script able to write `localStorage` could inject oversized or
malformed entries, broken image paths or misleading UI state. Not a remote
vulnerability, but easy to turn into a client-side availability issue.

**Fix.** Both stores validate every field, re-sanitise on write, discard corrupt
JSON and cap entry counts.

---

### F-09 — No CSRF/origin protection for future mutations

**Severity:** Low (preventive)

**Evidence.** The app currently has no mutations, but there was no shared
origin-check utility to protect the Server Actions / API writes that may be
added later.

**Fix.** `proxy.ts` rejects unsafe methods without a valid `Origin`, a
cross-site `Sec-Fetch-Site`, a host mismatch or an untrusted protocol. Same-host
HTTP origins are rejected in production. `TRUSTED_ORIGINS` / `APP_ORIGIN`
configure exceptions. Any future mutation should still perform authorization
and input validation; the proxy is not the authorization boundary.

---

### F-10 — No explicit CORS policy

**Severity:** Low

**Evidence.** `/api/suggest` was callable from any origin that could reach the
deployment, and no `Vary: Origin` was emitted.

**Fix.** `lib/security/cors.ts` only reflects allow-listed origins from
`CORS_ALLOWED_ORIGINS`; credentials are never allowed; `Vary: Origin` is always
set; preflights for unknown origins return `403`. Same-origin use needs no
configuration.

---

### F-11 — Silent/oversharing error paths

**Severity:** Low

**Evidence.** API failures could bubble into framework error pages, and
upstream paths appeared in some logs.

**Fix.** Public errors now use stable codes and generic messages with a request
id (`lib/security/errors/security-errors.ts`). TMDb logs include only the path,
error code and HTTP status — never query values or the token. `/api/suggest`
returns `503` with `Retry-After` when the upstream is unavailable.

---

### F-12 — No correlation IDs, health endpoint or security logs

**Severity:** Low

**Evidence.** Incidents could not be correlated across proxy, route handler and
upstream logs; there was no readiness signal for the limiter backend.

**Fix.** Added request ids, structured security logs with salted actor hashes,
log throttling, startup configuration checks (`instrumentation.ts`) and
`/api/health`.

---

### F-13 — Vulnerable dev-only transitive dependencies

**Severity:** Low (development-only, but a critical advisory)

**Evidence.** `npm audit` reported:

| Package | Severity | Path |
| --- | --- | --- |
| `cross-spawn` | Critical | dev tooling (transitive) |
| `picomatch` | High | dev tooling (transitive) |
| `minimatch` | Low | dev tooling (transitive) |

`npm audit --omit=dev` was already clean.

**Fix.** Ran `npm audit fix`; the tree now reports **0 vulnerabilities**.
`npm run security:audit` and `npm run security:audit:prod` are available in CI.

---

### F-14 — No authentication or authorization surface

**Severity:** Informational

The application has no users, sessions, privileged routes, uploads, database or
server actions. No fake authentication layer was added: inventing login/session
code would increase attack surface without protecting anything. If
authentication or persistence is added later, it must come with its own threat
model, session/CSRF strategy, authorization checks on every resource and
dedicated rate-limit policies (already defined: `auth`, `passwordReset`,
`registration`, `otp`, `account`).

## Security tests

Added Vitest (`vitest.config.mts`). Run with `npm test`; 71 tests across
`tests/security/` cover:

- URL/image/YouTube/IMDb/language sanitisation, including repeated-call
  consistency (a stateful-regex regression test).
- IP canonicalisation, trusted-hop selection, spoofed/malformed chains,
  CF/X-Real opt-ins and salted hashing.
- Rate-limit allow/deny boundaries, per-IP isolation, anonymous bucket,
  fail-closed `503`, conservative degraded fallback, fallback selection,
  headers and 429 response shape.
- CSRF origin rules (missing/cross-site/malformed/credentialed/trusted origins).
- CORS allow-listing, preflight detection and `Vary: Origin`.
- Zod query validation, page/id clamping, query budgets and JSON detection.
- CSP/header contents in production and development.
- Request-id validation.

Verification commands:

```bash
npm run security:check      # typecheck + lint + tests
npm run build               # Next.js production build
npm run security:audit:prod # production dependency audit
```

## Dependencies added

| Package | Type | Reason |
| --- | --- | --- |
| `ioredis` | runtime | Redis client for distributed rate limiting |
| `zod` | runtime (declared directly) | Request schema validation |
| `vitest` | dev | Security test runner |

`axios`, `next`, `react` and the UI libraries were already present. `zod` was
already installed transitively; it is now a direct dependency so validation
cannot disappear with a transitive update.

## Residual risks

1. **Token rotation (F-01) is an operational action.** Until the old token is
   rotated and client bundles/CDN caches are invalidated, the exposure remains.
2. **CSP `'unsafe-inline'` for scripts.** Mitigated by React escaping, a single
   static theme bootstrap with no user data, sanitised URLs and no other inline
   scripts. A strict nonce CSP requires giving up ISR/CDN caching
   (`SECURITY.md`).
3. **Chunked request bodies.** The proxy can only pre-check `Content-Length`.
   Nginx `client_max_body_size` and timeouts are required for the hard limit.
4. **Shared anonymous bucket.** If no trusted proxy source is configured, all
   clients share one rate-limit bucket. Production startup logs a warning;
   configure `TRUSTED_PROXY_HOPS`/`CF-Connecting-IP` correctly.
5. **Distributed limiter availability.** A Redis outage degrades page limits and
   closes sensitive endpoints. Redis itself must be monitored and sized; see
   the deployment guide.
6. **Image optimiser and static assets bypass the proxy.** They are bounded by
   Next.js configuration and must be rate-limited at the edge.
7. **Third-party content.** TMDb metadata is untrusted and sanitised, but a
   compromised upstream can still serve misleading content. Review links are
   restricted to `themoviedb.org`; homepages are validated HTTP(S) URLs.
8. **Dev dependency advisories** can reappear after upgrades; CI should run
   `npm run security:audit` regularly.
9. **No WAF/DDoS protection in the application.** Volumetric attacks must be
   handled at the edge.
10. **In-memory caches are per instance.** This is acceptable for a read-only
    catalogue and is bounded; it is not a consistency mechanism.
