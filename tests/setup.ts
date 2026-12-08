// Vitest sets NODE_ENV=test itself; the environment is configured here for
// modules that read it at import time.
delete process.env.REDIS_URL;
delete process.env.TRUSTED_PROXY_HOPS;
process.env.RATE_LIMIT_ALLOW_LOCAL_FALLBACK = "true";
process.env.APP_ORIGIN = "https://example.test";
