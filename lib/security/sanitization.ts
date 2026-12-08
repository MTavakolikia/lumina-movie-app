/* ============================================================
   Pure sanitisation helpers.

   These functions are intentionally dependency-free and safe to
   import from both Server Components and Client Components. They
   never throw: invalid input always degrades to `null` or "".
   ============================================================ */

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;
// Non-global twin: `RegExp.prototype.test` on a /g/ regex is stateful
// (lastIndex), which would make repeated validation intermittently fail.
const HAS_CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const MAX_URL_LENGTH = 2_048;

export interface SafeUrlOptions {
  /** Only allow `https:` URLs. */
  requireHttps?: boolean;
  /**
   * Optional host allow-list. An entry matches the exact host or any
   * subdomain of it (`themoviedb.org` matches `www.themoviedb.org`).
   */
  allowedHosts?: readonly string[];
}

/** Removes control characters / newlines and clamps length. */
export function sanitizeText(value: unknown, maxLength = 500): string {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL_CHARACTERS, " ").trim().slice(0, Math.max(0, maxLength));
}

/** Normalises a free-text search query. Never returns more than 80 chars. */
export function sanitizeSearchQuery(value: unknown): string {
  return sanitizeText(value, 80).replace(/\s+/g, " ").trim();
}

function hostMatches(hostname: string, allowedHosts: readonly string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return allowedHosts.some((entry) => {
    const allowed = entry.toLowerCase().replace(/^\.+|\.+$/g, "");
    return host === allowed || host.endsWith(`.${allowed}`);
  });
}

/**
 * Validates an external URL before it is used in an `href`/`src`.
 * Blocks `javascript:`, `data:`, `vbscript:`, credentials in the URL,
 * control characters and overlong URLs. Returns a normalised href.
 */
export function safeHttpUrl(value: unknown, options: SafeUrlOptions = {}): string | null {
  if (typeof value !== "string") return null;

  const raw = value.trim();
  if (!raw || raw.length > MAX_URL_LENGTH) return null;
  if (HAS_CONTROL_CHARACTERS.test(raw)) return null;
  if (raw.includes("\u0000") || raw.includes("\n") || raw.includes("\r")) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  const allowedProtocol = options.requireHttps
    ? url.protocol === "https:"
    : url.protocol === "https:" || url.protocol === "http:";

  if (!allowedProtocol) return null;
  if (url.username || url.password) return null;
  if (!url.hostname) return null;

  if (options.allowedHosts && !hostMatches(url.hostname, options.allowedHosts)) {
    return null;
  }

  return url.href;
}

/**
 * TMDb artwork paths must be a single absolute path segment tree.
 * Rejects traversal, protocol-relative values, query strings and hashes.
 */
export function safeImagePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.trim();
  if (!path || path.length > 200) return null;
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  if (path.includes("..") || path.includes("\\")) return null;
  if (!/^\/[A-Za-z0-9._~\-/]+$/.test(path)) return null;
  return path;
}

/** YouTube video IDs used in `youtube-nocookie.com/embed/<id>`. */
export function safeYoutubeKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim();
  return /^[A-Za-z0-9_-]{6,32}$/.test(key) ? key : null;
}

/** IMDb IDs are `tt` followed by 5–10 digits. */
export function safeImdbId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return /^tt\d{5,10}$/.test(id) ? id : null;
}

/** A conservative locale/language code validator. */
export function safeLanguageCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toLowerCase();
  return /^[a-z]{2,3}(-[a-z]{2})?$/.test(code) ? code : null;
}
