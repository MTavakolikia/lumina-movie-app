/* ============================================================
   HTTP security headers.

   Applied to every response by next.config.ts. The CSP is designed
   around this app's actual dependencies: Next.js chunk/style injection,
   next/font, TMDb artwork via /_next/image, YouTube trailers and the
   Google Maps embed on /contact.

   Note on `script-src 'unsafe-inline'`: Next.js emits per-page inline
   RSC hydration scripts, and this application relies on ISR/CDN caching
   (a nonce would force every page to become dynamic and defeat both
   caching and DoS headroom). All application data is rendered through
   React's escaping; there is no user-controlled innerHTML. See
   SECURITY.md for the trade-off and the nonce upgrade path.
   ============================================================ */

export interface SecurityHeader {
  key: string;
  value: string;
}

export interface CspOptions {
  production?: boolean;
  imageBase?: string;
}

function defaultImageBase(): string {
  return process.env.NEXT_PUBLIC_TMDB_IMAGE_BASE?.trim() || "https://image.tmdb.org";
}

function imageOrigin(imageBase: string, production: boolean): string | null {
  try {
    const url = new URL(imageBase);
    if (url.protocol === "https:") return url.origin;
    if (!production && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      return url.origin;
    }
    return null;
  } catch {
    return null;
  }
}

export function buildContentSecurityPolicy(options: CspOptions = {}): string {
  const production = options.production ?? process.env.NODE_ENV === "production";
  const imageBase = options.imageBase ?? defaultImageBase();
  const extraImageOrigin = imageOrigin(imageBase, production);

  const imageSources = new Set(["'self'", "data:", "blob:", "https://image.tmdb.org"]);
  if (extraImageOrigin) imageSources.add(extraImageOrigin);

  const connectSources = production
    ? ["'self'"]
    : ["'self'", "ws:", "wss:", "http://localhost:*", "http://127.0.0.1:*"];

  const directives = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${production ? "" : " 'unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${Array.from(imageSources).join(" ")}`,
    "font-src 'self' data:",
    `connect-src ${connectSources.join(" ")}`,
    "media-src 'self'",
    "frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com https://www.google.com",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];

  if (production) directives.push("upgrade-insecure-requests");

  return directives.join("; ");
}

function permissionsPolicy(): string {
  return [
    "accelerometer=()",
    "browsing-topics=()",
    "camera=()",
    "geolocation=()",
    "gyroscope=()",
    "magnetometer=()",
    "microphone=()",
    "payment=()",
    "usb=()",
    // The trailer iframe needs these; everything else is denied.
    'autoplay=(self "https://www.youtube-nocookie.com")',
    'encrypted-media=(self "https://www.youtube-nocookie.com")',
    'fullscreen=(self "https://www.youtube-nocookie.com")',
    'picture-in-picture=(self "https://www.youtube-nocookie.com")',
    "clipboard-write=(self)",
  ].join(", ");
}

export function getSecurityHeaders(options: CspOptions = {}): SecurityHeader[] {
  const production = options.production ?? process.env.NODE_ENV === "production";
  const headers: SecurityHeader[] = [
    { key: "Content-Security-Policy", value: buildContentSecurityPolicy(options) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: permissionsPolicy() },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
    { key: "Origin-Agent-Cluster", value: "?1" },
    { key: "X-DNS-Prefetch-Control", value: "off" },
    { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
    { key: "X-XSS-Protection", value: "0" },
  ];

  if (production) {
    // No `preload` on purpose: preload is a one-way commitment that should
    // only be enabled after every subdomain is HTTPS-only.
    headers.push({
      key: "Strict-Transport-Security",
      value: "max-age=63072000; includeSubDomains",
    });
  }

  return headers;
}
