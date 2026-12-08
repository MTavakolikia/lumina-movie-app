import { describe, expect, it } from "vitest";
import { getRequestId, newRequestId } from "@/lib/security/request-id";

function withHeader(value?: string) {
  return { headers: new Headers(value ? { "x-request-id": value } : {}) };
}

describe("request ids", () => {
  it("generates UUID-shaped ids", () => {
    const id = newRequestId();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(newRequestId()).not.toBe(id);
  });

  it("accepts a well-formed inbound id", () => {
    expect(getRequestId(withHeader("abcdef12"))).toBe("abcdef12");
    expect(getRequestId(withHeader("abc_def-123"))).toBe("abc_def-123");
  });

  it("replaces malformed or missing ids", () => {
    expect(getRequestId(withHeader("short"))).toMatch(/^[0-9a-f-]{36}$/);
    expect(getRequestId(withHeader("bad id with spaces"))).toMatch(/^[0-9a-f-]{36}$/);
    expect(getRequestId(withHeader("x".repeat(200)))).toMatch(/^[0-9a-f-]{36}$/);
    expect(getRequestId(withHeader())).toMatch(/^[0-9a-f-]{36}$/);
  });
});
