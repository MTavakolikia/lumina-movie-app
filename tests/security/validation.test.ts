import { describe, expect, it } from "vitest";
import {
  MAX_QUERY_LENGTH,
  isJsonRequest,
  parseMediaId,
  parsePage,
  suggestQuerySchema,
  validateQueryBudget,
} from "@/lib/security/validation";

describe("suggestQuerySchema", () => {
  it("sanitises the query and defaults the type", () => {
    const parsed = suggestQuerySchema.safeParse({ q: "  alien\u0000  " });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.q).toBe("alien");
      expect(parsed.data.type).toBe("movie");
    }
  });

  it("rejects queries longer than the limit after sanitisation", () => {
    const parsed = suggestQuerySchema.safeParse({ q: "a".repeat(MAX_QUERY_LENGTH + 1) });
    expect(parsed.success).toBe(false);
  });

  it("rejects unknown media types", () => {
    expect(suggestQuerySchema.safeParse({ q: "alien", type: "person" }).success).toBe(false);
  });
});

describe("parsePage", () => {
  it("clamps to 1..500 and falls back to 1", () => {
    expect(parsePage("5")).toBe(5);
    expect(parsePage("0")).toBe(1);
    expect(parsePage("9999")).toBe(1);
    expect(parsePage(null)).toBe(1);
    expect(parsePage("abc")).toBe(1);
  });
});

describe("parseMediaId", () => {
  it("accepts positive integers only", () => {
    expect(parseMediaId("550")).toBe(550);
    expect(parseMediaId("-1")).toBeNull();
    expect(parseMediaId("1.5")).toBeNull();
    expect(parseMediaId("2147483648")).toBeNull();
  });
});

describe("validateQueryBudget", () => {
  it("accepts small queries", () => {
    expect(validateQueryBudget(new URLSearchParams("q=alien&page=2"), 24, 512)).toBeNull();
  });

  it("rejects too many parameters and oversized values", () => {
    const many = new URLSearchParams();
    for (let i = 0; i < 30; i += 1) many.append(`p${i}`, "x");
    expect(validateQueryBudget(many, 24, 512)).not.toBeNull();
    expect(validateQueryBudget(new URLSearchParams(`q=${"a".repeat(600)}`), 24, 512)).not.toBeNull();
  });
});

describe("isJsonRequest", () => {
  it("matches the JSON media type with parameters", () => {
    expect(isJsonRequest(new Request("https://x.test", {
      headers: { "content-type": "application/json; charset=utf-8" },
    }))).toBe(true);
    expect(isJsonRequest(new Request("https://x.test", {
      headers: { "content-type": "text/plain" },
    }))).toBe(false);
  });
});
