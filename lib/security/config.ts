/* ============================================================
   Central security configuration.

   Read lazily (functions, not frozen constants) so that tests and
   short-lived build workers can change the environment between
   imports. Only import this module from server code.
   ============================================================ */

import { logSecurityEvent } from "@/lib/security/logging/security-logger";

function envString(name: string): string {
  return process.env[name]?.trim() ?? "";
}

function envBool(name: string, fallback: boolean): boolean {
  const value = envString(name).toLowerCase();
  if (!value) return fallback;
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  return fallback;
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const value = Number.parseInt(envString(name), 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(value, min), max);
}

function envList(name: string): string[] {
  return envString(name)
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

export function isTest(): boolean {
  return process.env.NODE_ENV === "test";
}

export interface SecurityConfig {
  /** Public origin of the deployed application, e.g. https://example.com. */
  appOrigin: string | null;
  /** Origins accepted for state-changing same-site requests / CORS. */
  trustedOrigins: string[];
  corsAllowedOrigins: string[];
  /** Number of trusted reverse proxy hops to walk from the right of XFF. */
  trustedProxyHops: number;
  trustCfConnectingIp: boolean;
  trustXRealIp: boolean;
  redisUrl: string | null;
  rateLimitSalt: string;
  /** When true, a missing Redis in production makes the limiter fail closed. */
  rateLimitRequired: boolean;
  allowLocalFallback: boolean;
  maxUrlLength: number;
  maxHeaderBytes: number;
  maxQueryParams: number;
  maxQueryValueLength: number;
  maxApiBodyBytes: number;
  maxMutationBodyBytes: number;
  tmdbMaxConcurrent: number;
  tmdbQueueTimeoutMs: number;
}

function validOrigin(value: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && !isProduction())) {
      return null;
    }
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function getSecurityConfig(): SecurityConfig {
  const production = isProduction();
  const appOrigin = validOrigin(envString("APP_ORIGIN"));

  const trustedOrigins = Array.from(
    new Set([
      ...(appOrigin ? [appOrigin] : []),
      ...envList("TRUSTED_ORIGINS")
        .map(validOrigin)
        .filter((origin): origin is string => Boolean(origin)),
    ]),
  );

  return {
    appOrigin,
    trustedOrigins,
    corsAllowedOrigins: envList("CORS_ALLOWED_ORIGINS")
      .map(validOrigin)
      .filter((origin): origin is string => Boolean(origin)),
    trustedProxyHops: envInt("TRUSTED_PROXY_HOPS", 0, 0, 8),
    trustCfConnectingIp: envBool("TRUST_CF_CONNECTING_IP", false),
    trustXRealIp: envBool("TRUST_X_REAL_IP", false),
    redisUrl: envString("REDIS_URL") || null,
    rateLimitSalt: envString("RATE_LIMIT_SALT") || "lumina-rate-limit",
    rateLimitRequired: envBool("RATE_LIMIT_REQUIRED", production),
    allowLocalFallback: envBool("RATE_LIMIT_ALLOW_LOCAL_FALLBACK", !production),
    maxUrlLength: envInt("MAX_URL_LENGTH", 2_048, 512, 16_384),
    maxHeaderBytes: envInt("MAX_HEADER_BYTES", 16_384, 4_096, 65_536),
    maxQueryParams: envInt("MAX_QUERY_PARAMS", 24, 1, 64),
    maxQueryValueLength: envInt("MAX_QUERY_VALUE_LENGTH", 512, 80, 4_096),
    maxApiBodyBytes: envInt("MAX_API_BODY_BYTES", 64 * 1_024, 1_024, 1_048_576),
    maxMutationBodyBytes: envInt("MAX_MUTATION_BODY_BYTES", 256 * 1_024, 1_024, 2_097_152),
    tmdbMaxConcurrent: envInt("TMDB_MAX_CONCURRENT", 16, 1, 128),
    tmdbQueueTimeoutMs: envInt("TMDB_QUEUE_TIMEOUT_MS", 5_000, 100, 30_000),
  };
}

/**
 * Verifies the deployment configuration once at server start. Problems are
 * logged as structured security events; the process is not killed because
 * public pages can still render safely with a conservative limiter.
 */
export function validateSecurityConfig(): string[] {
  const config = getSecurityConfig();
  const problems: string[] = [];

  if (isProduction()) {
    if (!envString("TMDB_API_TOKEN")) {
      problems.push("TMDB_API_TOKEN is not set; catalogue requests will be unauthenticated.");
    }
    if (!config.appOrigin) {
      problems.push("APP_ORIGIN is not set or is not a valid https origin.");
    }
    if (!config.redisUrl) {
      problems.push("REDIS_URL is not set; distributed rate limiting is disabled.");
    }
    if (config.trustedProxyHops === 0 && !config.trustCfConnectingIp && !config.trustXRealIp) {
      problems.push(
        "No trusted proxy IP source configured; per-client rate limiting falls back to a shared bucket.",
      );
    }
    if (envString("NEXT_PUBLIC_TMDB_API_TOKEN")) {
      problems.push(
        "NEXT_PUBLIC_TMDB_API_TOKEN is set and is exposed by convention; remove it and use TMDB_API_TOKEN.",
      );
    }
  }

  for (const problem of problems) {
    logSecurityEvent({
      event: "config_warning",
      level: "warn",
      reason: problem,
    });
  }

  return problems;
}
