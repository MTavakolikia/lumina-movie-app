import { describe, expect, it } from "vitest";
import { buildContentSecurityPolicy, getSecurityHeaders } from "@/lib/security/headers";

describe("buildContentSecurityPolicy", () => {
  it("locks down the risky directives in production", () => {
    const csp = buildContentSecurityPolicy({ production: true });
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("upgrade-insecure-requests");
    expect(csp).not.toContain("unsafe-eval");
  });

  it("allows the development websocket and eval only outside production", () => {
    const csp = buildContentSecurityPolicy({ production: false });
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toContain("ws:");
    expect(csp).not.toContain("upgrade-insecure-requests");
  });

  it("includes the configured image origin when it is https", () => {
    const csp = buildContentSecurityPolicy({
      production: true,
      imageBase: "https://images.example.test/t/p",
    });
    expect(csp).toContain("https://images.example.test");
  });

  it("ignores insecure image hosts in production", () => {
    const csp = buildContentSecurityPolicy({
      production: true,
      imageBase: "http://localhost:9000/img",
    });
    expect(csp).not.toContain("http://localhost:9000");
  });

  it("allows the YouTube trailer and Google Maps frames", () => {
    const csp = buildContentSecurityPolicy({ production: true });
    expect(csp).toContain("https://www.youtube-nocookie.com");
    expect(csp).toContain("https://www.google.com");
  });
});

describe("getSecurityHeaders", () => {
  it("emits the core header set", () => {
    const headers = getSecurityHeaders({ production: true });
    const map = new Map(headers.map((header) => [header.key, header.value]));
    expect(map.get("X-Content-Type-Options")).toBe("nosniff");
    expect(map.get("X-Frame-Options")).toBe("DENY");
    expect(map.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(map.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
    expect(map.get("X-Powered-By")).toBeUndefined();
    expect(map.get("Strict-Transport-Security")).toContain("max-age=");
    expect(map.get("Permissions-Policy")).toContain("camera=()");
  });

  it("omits HSTS outside production", () => {
    const headers = getSecurityHeaders({ production: false });
    expect(headers.find((header) => header.key === "Strict-Transport-Security")).toBeUndefined();
  });
});
