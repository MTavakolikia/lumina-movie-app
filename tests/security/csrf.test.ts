import { describe, expect, it } from "vitest";
import { getSecurityConfig } from "@/lib/security/config";
import { describeOrigin, isSafeMethod, isTrustedMutationOrigin } from "@/lib/security/csrf";

const config = {
  ...getSecurityConfig(),
  trustedOrigins: ["https://app.example.test"],
};

function request(method: string, headers: Record<string, string>) {
  return { method, headers: new Headers(headers) };
}

describe("isSafeMethod", () => {
  it("treats reads as safe", () => {
    expect(isSafeMethod("GET")).toBe(true);
    expect(isSafeMethod("head")).toBe(true);
    expect(isSafeMethod("POST")).toBe(false);
  });
});

describe("isTrustedMutationOrigin", () => {
  it("always allows safe methods", () => {
    expect(isTrustedMutationOrigin(request("GET", {}), config)).toBe(true);
  });

  it("rejects mutations without an Origin header", () => {
    expect(isTrustedMutationOrigin(request("POST", {}), config)).toBe(false);
    expect(isTrustedMutationOrigin(request("POST", { origin: "null" }), config)).toBe(false);
  });

  it("rejects malformed and credential-bearing origins", () => {
    expect(isTrustedMutationOrigin(request("POST", { origin: "not a url" }), config)).toBe(false);
    expect(
      isTrustedMutationOrigin(
        request("POST", { origin: "https://user:pass@app.example.test" }),
        config,
      ),
    ).toBe(false);
  });

  it("allows explicitly trusted origins", () => {
    expect(
      isTrustedMutationOrigin(
        request("POST", { origin: "https://app.example.test", host: "internal.local" }),
        config,
      ),
    ).toBe(true);
  });

  it("allows same-host origins outside production", () => {
    expect(
      isTrustedMutationOrigin(
        request("POST", {
          origin: "http://localhost:3000",
          host: "localhost:3000",
          "sec-fetch-site": "same-origin",
        }),
        config,
      ),
    ).toBe(true);
  });

  it("rejects same-host origins marked cross-site", () => {
    expect(
      isTrustedMutationOrigin(
        request("POST", {
          origin: "http://localhost:3000",
          host: "localhost:3000",
          "sec-fetch-site": "cross-site",
        }),
        config,
      ),
    ).toBe(false);
  });

  it("rejects host mismatches", () => {
    expect(
      isTrustedMutationOrigin(
        request("POST", { origin: "http://evil.test", host: "localhost:3000" }),
        config,
      ),
    ).toBe(false);
  });
});

describe("describeOrigin", () => {
  it("summarises an origin safely", () => {
    expect(describeOrigin("https://example.com/path?x=1")).toBe("https://example.com");
    expect(describeOrigin("javascript:alert(1)")).toBe("invalid");
    expect(describeOrigin(null)).toBe("invalid");
  });
});
