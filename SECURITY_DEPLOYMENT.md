# Security deployment guide

This guide covers everything outside the Next.js process that the application's
security depends on: secrets, Redis, reverse proxies, CDN/WAF, monitoring and
the nonce-CSP upgrade path. Read [`SECURITY.md`](./SECURITY.md) first for the
application model.

## 1. Production environment variables

Only variables marked **required** must be set. Defaults are applied when a
variable is absent.

### Secrets and identity

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `TMDB_API_TOKEN` | Yes | — | Server-only v4 Read Access Token. Never prefix with `NEXT_PUBLIC_`. |
| `RATE_LIMIT_SALT` | Yes | `lumina-rate-limit` | Long random value. Hashes IPs for keys/logs. Rotating resets all buckets. |
| `APP_ORIGIN` | Yes | — | Canonical HTTPS origin, e.g. `https://lumina.example.com`. Used for CSRF/HSTS context. |
| `REDIS_URL` | Yes | — | `rediss://user:pass@host:6379/0`. TLS is validated by Node's CA store. |
| `TRUSTED_PROXY_HOPS` | Yes* | `0` | Number of proxies in front of Next.js. `1` for a single Nginx, `2` for Cloudflare + Nginx. |
| `TRUST_CF_CONNECTING_IP` | No | `false` | Only enable when the origin is reachable **exclusively** through Cloudflare. |
| `TRUST_X_REAL_IP` | No | `false` | Only enable when a trusted proxy sets it and strips client-supplied values. |
| `TRUSTED_ORIGINS` | No | — | Extra origins allowed to submit unsafe methods, comma separated. |
| `CORS_ALLOWED_ORIGINS` | No | — | Browser origins allowed to call `/api/*`. Never `*`. |
| `RATE_LIMIT_ALLOW_LOCAL_FALLBACK` | No | `false` in production | Emergency only: lets sensitive endpoints use the per-instance limiter when Redis is absent. Leave false. |

\* `TRUSTED_PROXY_HOPS`, `TRUST_CF_CONNECTING_IP` or `TRUST_X_REAL_IP` must be
configured, otherwise per-client limits collapse into a shared anonymous
bucket. The app logs a warning at startup but does not crash.

### Request and upstream budgets

| Variable | Default | Purpose |
| --- | --- | --- |
| `MAX_URL_LENGTH` | `2048` | Reject longer URLs (414) |
| `MAX_HEADER_BYTES` | `16384` | Reject larger header sets (431) |
| `MAX_QUERY_PARAMS` | `24` | Reject parameter flooding (400) |
| `MAX_QUERY_VALUE_LENGTH` | `512` | Reject oversized values (400) |
| `MAX_API_BODY_BYTES` | `65536` | Declared API body cap (413) |
| `MAX_MUTATION_BODY_BYTES` | `262144` | Declared page/action body cap (413) |
| `TMDB_MAX_CONCURRENT` | `16` | Outbound TMDb concurrency |
| `TMDB_QUEUE_TIMEOUT_MS` | `5000` | Max wait in the TMDb queue |

Optional: `TMDB_API_BASE_URL` (HTTPS, or localhost in development only) and
`NEXT_PUBLIC_TMDB_IMAGE_BASE` (HTTPS; must be public because it is rendered in
both server and client output).

**Do not set `NEXT_PUBLIC_TMDB_API_TOKEN`.** It is no longer read and the startup
check warns about it. If it was ever deployed, rotate the token.

## 2. Redis

The rate limiter is only distributed when Redis is configured. Without it,
production serves public pages through a conservative per-instance limiter and
returns `503` on sensitive API/search endpoints.

### Requirements

- Use a **dedicated Redis logical database or instance** for the limiter. Do
  not share the keyspace with queues or caches.
- Enable TLS (`rediss://`) whenever Redis is not on a private loopback network.
  Credentials are passed in the URL; AUTH and ACL users are supported by
  ioredis.
- Keep latency low (< 5 ms typical). The client uses a 750 ms command timeout,
  1 s connect timeout and `enableOfflineQueue: false`, so a slow Redis degrades
  quickly rather than stalling the web process.
- Size for peak requests × policies × instances. Every protected request
  writes at least one key and the global bucket adds one more for API/search.
  A few hundred MB is normally plenty because keys are short-lived.
- Use `noeviction` (or a dedicated instance). Evicting rate-limit keys lets a
  flood reset its own counters. `allkeys-lru` is a last-resort compromise, not a
  recommendation.
- Persistence (RDB/AOF) is **not required**: losing counters only briefly
  relaxes limits. Disable persistence if your provider allows it.
- Set `maxclients` above `instances × expected concurrent requests`. The
  client opens one connection per process and reconnects with capped backoff.

### Verify

```bash
redis-cli -u "$REDIS_URL" PING          # PONG
redis-cli -u "$REDIS_URL" --scan --pattern 'lumina:rl:*' | head
```

Keys look like `lumina:rl:<policy>:<dimension>:<sha256-prefix>`. The hash is
salted with `RATE_LIMIT_SALT`, so raw IPs never appear in Redis or logs.

### High availability

The bundled client connects to a single Redis endpoint. Use a managed Redis
with automatic failover and a stable endpoint, or put a proxy (e.g. Envoy/
Twemproxy) in front of Sentinel. If you need first-class Sentinel/Cluster
support, extend `lib/security/rate-limit/redis.ts` and add tests for the
failure modes. During failover the limiter fails closed on sensitive endpoints
and degrades on pages, which is the intended safety property.

## 3. Reverse proxy (Nginx)

The proxy must:

1. Terminate TLS and redirect HTTP → HTTPS.
2. Strip client-supplied forwarding headers and set its own.
3. Limit body/header sizes (authoritative hard limits).
4. Pass the correct client IP to Next.js.

Example (adapt names, paths and certificates):

```nginx
# Real client IP. Replace with your edge/CDN ranges. Never use 0.0.0.0/0
# unless the origin is unreachable from the public internet.
set_real_ip_from 10.0.0.0/8;
real_ip_header X-Forwarded-For;
real_ip_recursive on;

limit_req_zone $binary_remote_addr zone=page:10m rate=10r/s;
limit_req_zone $binary_remote_addr zone=api:10m rate=2r/s;
limit_conn_zone $binary_remote_addr zone=conn:10m;

server {
    listen 443 ssl http2;
    server_name lumina.example.com;

    ssl_certificate     /etc/letsencrypt/live/lumina.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/lumina.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;

    # Hard request limits (the app also checks Content-Length).
    client_max_body_size 1m;
    client_header_buffer_size 16k;
    large_client_header_buffers 4 16k;
    client_body_timeout 10s;
    client_header_timeout 10s;
    send_timeout 20s;

    add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;

    location /api/ {
        limit_req zone=api burst=5 nodelay;
        limit_conn conn 20;
        proxy_pass http://127.0.0.1:3000;
        include /etc/nginx/proxy_params;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 15s;
    }

    location /_next/image {
        # Image optimisation is CPU/bandwidth heavy and bypasses the app
        # proxy matcher. Limit it at the edge.
        limit_req zone=page burst=20 nodelay;
        limit_conn conn 10;
        proxy_pass http://127.0.0.1:3000;
        include /etc/nginx/proxy_params;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        expires 30d;
        add_header Cache-Control "public, immutable";
    }

    location /_next/static/ {
        limit_conn conn 20;
        proxy_pass http://127.0.0.1:3000;
        include /etc/nginx/proxy_params;
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    location / {
        limit_req zone=page burst=20 nodelay;
        limit_conn conn 30;
        proxy_pass http://127.0.0.1:3000;
        include /etc/nginx/proxy_params;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
}
```

With this single-proxy setup, set `TRUSTED_PROXY_HOPS=1`.

If Cloudflare sits in front of Nginx, append its published IP ranges to
`set_real_ip_from`, keep `real_ip_header X-Forwarded-For`, and set
`TRUSTED_PROXY_HOPS=2` (Cloudflare + Nginx). Only enable
`TRUST_CF_CONNECTING_IP=true` if the origin firewall accepts traffic solely
from Cloudflare; otherwise a direct client could spoof the header.

**Never** configure Nginx to pass a client-supplied `X-Forwarded-For` through
unchanged. `$proxy_add_x_forwarded_for` appends the real peer address, and the
app trusts only the configured number of right-most hops.

## 4. CDN / WAF

Recommended rules (names vary by provider):

- Cache `/_next/static/*` and optimised images aggressively; cache HTML
  according to the app's ISR headers (`s-maxage`).
- Rate-limit by client IP at the edge as a first line:
  - `/api/*`: e.g. 30 requests/minute with a burst allowance.
  - `/_next/image`: e.g. 120 requests/minute.
  - Everything else: e.g. 120 requests/minute.
- Block or challenge obvious bot traffic, but do **not** challenge
  `/api/health`; use a separate internal probe if possible.
- Enable managed WAF rules for XSS/SQLi/RCE signatures even though the app
  validates input; they reduce probing noise.
- Enforce TLS 1.2+, HSTS at the edge, and a maximum request body size.
- Keep the origin unreachable except from the CDN/proxy network.

The application limiter is still required: edge rules are coarse and can be
bypassed if the origin is reachable.

## 5. Health checks and monitoring

`GET /api/health` always returns HTTP 200 with a JSON body:

```json
{
  "status": "ok",
  "checks": {
    "application": "ok",
    "rateLimit": "redis",
    "sensitiveEndpoints": "ok"
  }
}
```

In production, `status` is `degraded` whenever:
- `rateLimit` is not `redis`, or
- `rateLimit` is `unavailable`.

Alert on:

- `status == "degraded"` for more than 2 minutes.
- A `rate_limit_redis_error`, `rate_limit_backend_failure` or
  `rate_limit_unavailable` security log event.
- A spike in `rate_limit_exceeded` (possible attack or a limit that is too
  tight).
- `5xx` rate above baseline; `503` from sensitive endpoints means the limiter
  is down.
- Redis latency, connection count and memory.

Do **not** make the load-balancer liveness probe depend on Redis: a Redis
outage should not remove every application instance. Use `/api/health` for
readiness/alerting and a trivial TCP/HTTP check for liveness.

## 6. Logging

Security events are single-line JSON on stdout/stderr (`console.info/warn/
error`). Ship them to your collector and index:

- `requestId` for correlation with access logs and upstream traces.
- `event`, `level`, `route`, `method`, `status`, `policy`, `reason`,
  `errorCode`, `actor` (salted hash, never the raw IP).
- Query strings are stripped by the logger; do not add raw headers, cookies,
  tokens or bodies to metadata.

Recommended retention: 30–90 days for security events, longer for aggregate
metrics. Restrict access because actor hashes are pseudonymous personal data.

## 7. CSP nonce upgrade path (optional)

The default CSP uses `'unsafe-inline'` for scripts to keep ISR/CDN caching.
If your threat model requires a strict nonce:

1. Remove `export const revalidate` from all pages (they become dynamic).
2. In `proxy.ts`, generate a per-request nonce, put it in a request header, and
   set `Content-Security-Policy` with `'nonce-<value>'` and
   `'strict-dynamic'` on the response.
3. Read the nonce in `app/layout.tsx` (e.g. `headers()`) and add it to the
   inline theme script.
4. Remove the static CSP header from `next.config.ts` to avoid duplicates.
5. Load-test the now-dynamic rendering path; capacity requirements increase.

Do not mix a static `'unsafe-inline'` policy with a nonce policy — the browser
ignores the nonce when `'unsafe-inline'` is also present.

## 8. Container / platform notes

- Set `NODE_ENV=production`; the app uses it to enable HSTS,
  `upgrade-insecure-requests`, strict origin checks and fail-closed defaults.
- Run `next build` and `next start` (or the platform's equivalent). The proxy
  runs on the Node.js runtime in Next.js 16 and can therefore use `ioredis`.
- Inject secrets at runtime, not build time. `TMDB_API_TOKEN` is read lazily in
  the server process; `NEXT_PUBLIC_TMDB_IMAGE_BASE` is the only public value.
- Set a non-root user, read-only filesystem where possible, and a memory limit
  above the bounded caches plus TMDb concurrency.
- Scale horizontally freely: rate-limit state is in Redis, not in the process.
  The in-memory TMDb cache is per instance and only an optimisation.
- On Kubernetes, use a `PodDisruptionBudget`, a readiness probe on
  `/api/health` (parse the body, not just the status) and a liveness probe on a
  trivial endpoint.

## 9. Token rotation runbook (F-01)

1. Create a new TMDb v4 Read Access Token and update `TMDB_API_TOKEN` in the
   secret manager.
2. Redeploy/restart all instances.
3. Revoke the old token in TMDb.
4. Purge CDN and browser caches for HTML/JS built before the change if the old
   `NEXT_PUBLIC_` variable was ever deployed.
5. Confirm no environment still defines `NEXT_PUBLIC_TMDB_API_TOKEN`
   (`grep -R` in your deployment config).
6. Verify `/api/suggest` and a details page load, and that startup logs contain
   no `config_warning` about the public variable.

## 10. Deployment checklist

- [ ] `TMDB_API_TOKEN` set and rotated after the public-prefix fix.
- [ ] `NEXT_PUBLIC_TMDB_API_TOKEN` absent everywhere.
- [ ] `REDIS_URL` points at a dedicated, TLS-protected Redis; `PING` works.
- [ ] `RATE_LIMIT_SALT` is long and random.
- [ ] `APP_ORIGIN` and `TRUSTED_PROXY_HOPS` match the real topology.
- [ ] Origin is unreachable except through the proxy/CDN.
- [ ] Nginx/CDN body, header and rate limits enabled (including
      `/_next/image` and static assets).
- [ ] `/api/health` returns `status: "ok"` and `rateLimit: "redis"`.
- [ ] Security JSON logs are collected and alerts are configured.
- [ ] HSTS/TLS verified with an external scanner.
- [ ] `npm run security:check` and `npm run build` pass in CI.
- [ ] `npm audit` / `npm run security:audit` runs on a schedule.
