import type { NextConfig } from "next";
import { getSecurityHeaders } from "./lib/security/headers";

/*
 * Security-related configuration.
 *
 * - Security headers are applied to every response.
 * - Remote image hosts are restricted to the TMDb image CDN.
 * - Local IP image optimization is only enabled outside production.
 * - Image redirects are disabled (redirects could bypass remotePatterns).
 */
const isDev = process.env.NODE_ENV !== "production";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,

  images: {
    // Required for the optional offline TMDb mock (scripts/mock-tmdb.mjs).
    // Never allow this in production: it permits requests to loopback and
    // private address ranges through the image optimizer.
    dangerouslyAllowLocalIP: isDev,
    dangerouslyAllowSVG: false,
    maximumRedirects: 0,
    minimumCacheTTL: 60 * 60 * 24,
    // DetailsView requests quality 78; unsupported qualities return 400.
    qualities: [75, 78],
    localPatterns: [
      {
        pathname: "/**",
        search: "",
      },
    ],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "image.tmdb.org",
        port: "",
        pathname: "/t/p/**",
        search: "",
      },
      ...(isDev
        ? [
            {
              protocol: "http" as const,
              hostname: "127.0.0.1",
              pathname: "/img/**",
              search: "",
            },
            {
              protocol: "http" as const,
              hostname: "localhost",
              pathname: "/img/**",
              search: "",
            },
          ]
        : []),
    ],
  },

  experimental: {
    serverActions: {
      // Server Actions are public entry points; keep their bodies small.
      bodySizeLimit: "256kb",
    },
  },

  async headers() {
    return [
      {
        source: "/(.*)",
        headers: getSecurityHeaders(),
      },
    ];
  },
};

export default nextConfig;
