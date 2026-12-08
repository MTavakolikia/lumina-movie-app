import { describe, expect, it } from "vitest";
import { getSecurityConfig, type SecurityConfig } from "@/lib/security/config";
import {
  actorForLog,
  getClientIp,
  hashIdentifier,
  normalizeIp,
  parseForwardedFor,
} from "@/lib/security/ip-address";

function configWith(overrides: Partial<SecurityConfig>): SecurityConfig {
  return { ...getSecurityConfig(), ...overrides };
}

describe("normalizeIp", () => {
  it("accepts and canonicalises IPv4", () => {
    expect(normalizeIp("203.0.113.7")).toBe("203.0.113.7");
    expect(normalizeIp(" 203.0.113.7 ")).toBe("203.0.113.7");
    expect(normalizeIp("203.0.113.7:8080")).toBe("203.0.113.7");
  });

  it("canonicalises IPv6 and mapped addresses", () => {
    expect(normalizeIp("::1")).toBe("0:0:0:0:0:0:0:1");
    expect(normalizeIp("[::1]")).toBe("0:0:0:0:0:0:0:1");
    expect(normalizeIp("::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(normalizeIp("2001:DB8::1")).toBe("2001:db8:0:0:0:0:0:1");
  });

  it("rejects malformed, zoned and non-IP values", () => {
    expect(normalizeIp("not-an-ip")).toBeNull();
    expect(normalizeIp("fe80::1%eth0")).toBeNull();
    expect(normalizeIp("999.1.1.1")).toBeNull();
    expect(normalizeIp("")).toBeNull();
    expect(normalizeIp(null)).toBeNull();
  });
});

describe("parseForwardedFor", () => {
  it("splits, trims and caps the chain", () => {
    expect(parseForwardedFor(" 1.1.1.1 , 2.2.2.2 ")).toEqual(["1.1.1.1", "2.2.2.2"]);
    const many = Array.from({ length: 40 }, (_, i) => `10.0.0.${i}`).join(",");
    expect(parseForwardedFor(many)).toHaveLength(20);
    expect(parseForwardedFor(null)).toEqual([]);
  });
});

describe("getClientIp", () => {
  it("ignores forwarded headers when no proxy is trusted", () => {
    const headers = new Headers({
      "x-forwarded-for": "203.0.113.7",
      "cf-connecting-ip": "203.0.113.8",
      "x-real-ip": "203.0.113.9",
    });
    expect(getClientIp(headers, configWith({ trustedProxyHops: 0 }))).toBeNull();
  });

  it("walks the correct number of trusted hops", () => {
    const single = new Headers({ "x-forwarded-for": "203.0.113.7" });
    expect(getClientIp(single, configWith({ trustedProxyHops: 1 }))).toBe("203.0.113.7");

    // CDN -> Nginx -> app: the first entry is the real client, the second
    // is the CDN address appended by Nginx.
    const headers = new Headers({ "x-forwarded-for": "198.51.100.1, 203.0.113.7" });
    expect(getClientIp(headers, configWith({ trustedProxyHops: 1 }))).toBe("203.0.113.7");
    expect(getClientIp(headers, configWith({ trustedProxyHops: 2 }))).toBe("198.51.100.1");
  });

  it("returns null when the chain is shorter than the trusted hops", () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.7" });
    expect(getClientIp(headers, configWith({ trustedProxyHops: 2 }))).toBeNull();
  });

  it("returns null for malformed selected entries", () => {
    const headers = new Headers({ "x-forwarded-for": "garbage, 10.0.0.1" });
    expect(getClientIp(headers, configWith({ trustedProxyHops: 2 }))).toBeNull();
  });

  it("uses CF-Connecting-IP / X-Real-IP only when opted in", () => {
    const headers = new Headers({
      "cf-connecting-ip": "203.0.113.8",
      "x-real-ip": "203.0.113.9",
    });
    expect(getClientIp(headers, configWith({ trustCfConnectingIp: true }))).toBe(
      "203.0.113.8",
    );
    expect(
      getClientIp(headers, configWith({ trustCfConnectingIp: false, trustXRealIp: true })),
    ).toBe("203.0.113.9");
  });
});

describe("identifier hashing", () => {
  it("is stable, salted and non-reversible", () => {
    const a = hashIdentifier("203.0.113.7", "salt-a");
    const b = hashIdentifier("203.0.113.7", "salt-a");
    const c = hashIdentifier("203.0.113.7", "salt-b");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toHaveLength(32);
    expect(a).not.toContain("203.0.113.7");
    expect(actorForLog("203.0.113.7", "salt-a")).toHaveLength(12);
    expect(actorForLog(null, "salt-a")).toBe(actorForLog(null, "salt-a"));
  });
});
