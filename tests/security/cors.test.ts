import { describe, expect, it } from "vitest";
import { getSecurityConfig } from "@/lib/security/config";
import { corsForRequest, isPreflight } from "@/lib/security/cors";

const config = {
  ...getSecurityConfig(),
  corsAllowedOrigins: ["https://partner.example.test"],
};

function request(method: string, headers: Record<string, string>) {
  return { method, headers: new Headers(headers) };
}

describe("corsForRequest", () => {
  it("never reflects an unlisted origin", () => {
    const result = corsForRequest(request("GET", { origin: "https://evil.test" }), config);
    expect(result.allowed).toBe(false);
    expect(result.headers["Access-Control-Allow-Origin"]).toBeUndefined();
    expect(result.headers.Vary).toBe("Origin");
  });

  it("returns explicit headers for an allow-listed origin", () => {
    const result = corsForRequest(
      request("GET", { origin: "https://partner.example.test" }),
      config,
    );
    expect(result.allowed).toBe(true);
    expect(result.headers["Access-Control-Allow-Origin"]).toBe("https://partner.example.test");
    expect(result.headers["Access-Control-Allow-Methods"]).toContain("GET");
    expect(result.headers["Access-Control-Allow-Credentials"]).toBeUndefined();
  });

  it("does not allow an absent origin", () => {
    expect(corsForRequest(request("GET", {}), config).allowed).toBe(false);
  });
});

describe("isPreflight", () => {
  it("detects OPTIONS + origin + request-method", () => {
    expect(
      isPreflight(
        request("OPTIONS", {
          origin: "https://partner.example.test",
          "access-control-request-method": "GET",
        }),
      ),
    ).toBe(true);
    expect(isPreflight(request("OPTIONS", { origin: "https://partner.example.test" }))).toBe(false);
    expect(
      isPreflight(
        request("GET", {
          origin: "https://partner.example.test",
          "access-control-request-method": "GET",
        }),
      ),
    ).toBe(false);
  });
});
