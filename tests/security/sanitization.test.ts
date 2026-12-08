import { describe, expect, it } from "vitest";
import {
  safeHttpUrl,
  safeImagePath,
  safeImdbId,
  safeLanguageCode,
  safeYoutubeKey,
  sanitizeSearchQuery,
  sanitizeText,
} from "@/lib/security/sanitization";

describe("sanitizeText", () => {
  it("removes control characters and trims", () => {
    expect(sanitizeText("  hello\u0000\nworld  ")).toBe("hello  world");
  });

  it("clamps to the requested length", () => {
    expect(sanitizeText("a".repeat(50), 10)).toHaveLength(10);
  });

  it("returns an empty string for non-strings", () => {
    expect(sanitizeText(42)).toBe("");
    expect(sanitizeText(null)).toBe("");
  });
});

describe("sanitizeSearchQuery", () => {
  it("collapses whitespace and caps at 80 characters", () => {
    expect(sanitizeSearchQuery("  star   wars ")).toBe("star wars");
    expect(sanitizeSearchQuery("x".repeat(200))).toHaveLength(80);
  });
});

describe("safeHttpUrl", () => {
  it("accepts https URLs", () => {
    expect(safeHttpUrl("https://example.com/path?q=1")).toBe(
      "https://example.com/path?q=1",
    );
  });

  it("rejects javascript:, data: and vbscript: URLs", () => {
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("JaVaScRiPt:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(safeHttpUrl("vbscript:msgbox(1)")).toBeNull();
  });

  it("rejects embedded credentials", () => {
    expect(safeHttpUrl("https://user:pass@example.com/")).toBeNull();
  });

  it("rejects control characters and overlong values", () => {
    expect(safeHttpUrl("https://example.com/\nheader")).toBeNull();
    expect(safeHttpUrl(`https://example.com/${"a".repeat(3_000)}`)).toBeNull();
  });

  it("honours requireHttps", () => {
    expect(safeHttpUrl("http://example.com", { requireHttps: true })).toBeNull();
    expect(safeHttpUrl("http://example.com")).toBe("http://example.com/");
  });

  it("matches allowed hosts and their subdomains only", () => {
    const options = { allowedHosts: ["themoviedb.org"] };
    expect(safeHttpUrl("https://themoviedb.org/x", options)).not.toBeNull();
    expect(safeHttpUrl("https://www.themoviedb.org/x", options)).not.toBeNull();
    expect(safeHttpUrl("https://evilmoviedb.org/x", options)).toBeNull();
    expect(safeHttpUrl("https://themoviedb.org.evil.test/x", options)).toBeNull();
  });

  it("does not depend on regex state between calls", () => {
    // Regression: a /g/ regex reused with .test() alternates results.
    for (let i = 0; i < 50; i += 1) {
      expect(safeHttpUrl("https://example.com/ok")).toBe("https://example.com/ok");
      expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    }
  });
});

describe("safeImagePath", () => {
  it("accepts TMDb-style paths", () => {
    expect(safeImagePath("/abc123.jpg")).toBe("/abc123.jpg");
    expect(safeImagePath("/t/p/w500/abc.jpg")).toBe("/t/p/w500/abc.jpg");
  });

  it("rejects traversal, protocol-relative and query strings", () => {
    expect(safeImagePath("../etc/passwd")).toBeNull();
    expect(safeImagePath("/a/../../b.jpg")).toBeNull();
    expect(safeImagePath("//evil.example/x.jpg")).toBeNull();
    expect(safeImagePath("https://evil.example/x.jpg")).toBeNull();
    expect(safeImagePath("/x.jpg?y=1")).toBeNull();
    expect(safeImagePath("/x\\y.jpg")).toBeNull();
    expect(safeImagePath("/x y.jpg")).toBeNull();
  });
});

describe("safeYoutubeKey", () => {
  it("accepts valid ids and rejects injection", () => {
    expect(safeYoutubeKey("dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(safeYoutubeKey("abc_-123")).toBe("abc_-123");
    expect(safeYoutubeKey("abc/../../evil")).toBeNull();
    expect(safeYoutubeKey("<script>")).toBeNull();
    expect(safeYoutubeKey("short")).toBeNull();
  });
});

describe("safeImdbId", () => {
  it("only accepts tt-prefixed numeric ids", () => {
    expect(safeImdbId("tt0111161")).toBe("tt0111161");
    expect(safeImdbId("0111161")).toBeNull();
    expect(safeImdbId("tt01<script>")).toBeNull();
  });
});

describe("safeLanguageCode", () => {
  it("validates locale codes", () => {
    expect(safeLanguageCode("en")).toBe("en");
    expect(safeLanguageCode("pt-BR")).toBe("pt-br");
    expect(safeLanguageCode("english")).toBeNull();
    expect(safeLanguageCode("en<script>")).toBeNull();
  });
});
