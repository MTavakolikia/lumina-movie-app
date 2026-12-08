/* ============================================================
   Client IP extraction and canonicalisation.

   X-Forwarded-For is NOT trusted by default. A deployment must
   explicitly declare how many reverse proxies sit in front of Next
   (TRUSTED_PROXY_HOPS=1 for a single Nginx, 2 for Cloudflare+Nginx)
   or opt in to CF-Connecting-IP / X-Real-IP. The selected value is
   always validated and canonicalised; malformed chains return null
   so an attacker cannot poison the rate-limit bucket.
   ============================================================ */

import { createHash } from "node:crypto";
import { isIP } from "node:net";
import type { SecurityConfig } from "@/lib/security/config";

function canonicalizeIpv6(input: string): string | null {
  let value = input.toLowerCase();

  // IPv4-mapped notation: ::ffff:192.0.2.1
  if (value.startsWith("::ffff:") && isIP(value.slice(7)) === 4) {
    return value.slice(7);
  }

  // Embedded IPv4 tail (rare but legal): 2001:db8::192.0.2.1
  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    if (lastColon < 0) return null;
    const v4 = value.slice(lastColon + 1);
    if (isIP(v4) !== 4) return null;
    const octets = v4.split(".").map((part) => Number(part));
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    value = `${value.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = value.split("::");
  if (halves.length > 2) return null;

  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const groups = [...head, ...tail];

  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;

  let full: string[];
  if (halves.length === 1) {
    if (groups.length !== 8) return null;
    full = groups;
  } else {
    const missing = 8 - groups.length;
    if (missing < 1) return null;
    full = [...head, ...Array.from({ length: missing }, () => "0"), ...tail];
  }

  const normalised = full.map((group) => Number.parseInt(group, 16).toString(16));

  // Collapse IPv4-mapped addresses in their hex form too.
  if (
    normalised.slice(0, 5).every((group) => group === "0") &&
    normalised[5] === "ffff" &&
    normalised.length === 8
  ) {
    return [
      Number.parseInt(normalised[6], 16) >> 8,
      Number.parseInt(normalised[6], 16) & 0xff,
      Number.parseInt(normalised[7], 16) >> 8,
      Number.parseInt(normalised[7], 16) & 0xff,
    ].join(".");
  }

  return normalised.join(":");
}

/**
 * Accepts bare IPv4/IPv6, `[IPv6]` and IPv4 with a port. Rejects zones,
 * malformed values and anything `node:net` does not recognise.
 */
export function normalizeIp(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;

  let raw = value.trim();
  if (!raw) return null;

  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    if (end <= 1) return null;
    raw = raw.slice(1, end);
  } else {
    const withPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(raw);
    if (withPort) raw = withPort[1];
  }

  // Zone identifiers make the address ambiguous for allow/deny decisions.
  if (raw.includes("%")) return null;

  const version = isIP(raw);
  if (version === 4) return raw;
  if (version === 6) return canonicalizeIpv6(raw);
  return null;
}

export function parseForwardedFor(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .slice(0, 20);
}

/**
 * Resolves the client IP from explicitly trusted inputs. Returns null when
 * no trustworthy value exists — callers must use a shared anonymous bucket.
 */
export function getClientIp(headers: Headers, config: SecurityConfig): string | null {
  if (config.trustCfConnectingIp) {
    const cf = normalizeIp(headers.get("cf-connecting-ip"));
    if (cf) return cf;
  }

  if (config.trustXRealIp) {
    const real = normalizeIp(headers.get("x-real-ip"));
    if (real) return real;
  }

  if (config.trustedProxyHops > 0) {
    const chain = parseForwardedFor(headers.get("x-forwarded-for"));
    if (chain.length < config.trustedProxyHops) return null;
    const index = chain.length - config.trustedProxyHops;
    return normalizeIp(chain[index]);
  }

  return null;
}

export function hashIdentifier(identifier: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${identifier}`).digest("hex").slice(0, 32);
}

/** Stable, non-reversible actor id for security logs. */
export function actorForLog(ip: string | null, salt: string): string {
  return hashIdentifier(ip ?? "anonymous", salt).slice(0, 12);
}
