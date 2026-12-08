/* ============================================================
   Edge-of-application request protection.

   This is a defensive layer, not the authorization boundary:
   every route handler and Server Action must still validate its own
   inputs and authorization. Proxy runs on the Node.js runtime in
   Next.js 16, which lets it use the same Redis limiter as routes.
   ============================================================ */

import { NextResponse, type NextRequest } from "next/server";
import { getSecurityConfig } from "@/lib/security/config";
import { corsForRequest, isPreflight } from "@/lib/security/cors";
import { isTrustedMutationOrigin } from "@/lib/security/csrf";
import { errorResponse } from "@/lib/security/errors/security-errors";
import { actorForLog, getClientIp } from "@/lib/security/ip-address";
import { logSecurityEvent } from "@/lib/security/logging/security-logger";
import {
  createRateLimitResponse,
  enforceRateLimit,
  applyRateLimitHeaders,
} from "@/lib/security/rate-limit";
import { getRateLimitPolicy, type RateLimitPolicyName } from "@/lib/security/rate-limit/policies";
import { newRequestId } from "@/lib/security/request-id";
import { validateQueryBudget } from "@/lib/security/validation";

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function policyForPath(pathname: string, method: string): RateLimitPolicyName | null {
  if (pathname === "/api/health") return null;

  // /api/suggest owns its tighter `searchApi` policy inside the route
  // handler (with its own response headers). Rate-limiting it twice here
  // would halve the intended budget and emit conflicting headers.
  if (pathname === "/api/suggest") return null;

  if (MUTATION_METHODS.has(method)) return "mutation";

  if (pathname.startsWith("/api/")) return "generalApi";
  if (pathname === "/search" || pathname.startsWith("/search/")) return "searchPage";
  if (/^\/(movies|tv|person)\/\d+\/?$/.test(pathname)) return "detailsPage";
  return "pageRead";
}

function headerBytes(headers: Headers): number {
  let total = 0;
  for (const [key, value] of headers) {
    total += key.length + value.length + 4;
  }
  return total;
}

function textResponse(
  message: string,
  status: number,
  requestId: string,
  extra?: Record<string, string>,
): NextResponse {
  return new NextResponse(message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Request-Id": requestId,
      ...extra,
    },
  });
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const config = getSecurityConfig();
  const requestId = newRequestId();
  const pathname = request.nextUrl.pathname;
  const method = request.method.toUpperCase();
  const isApi = pathname.startsWith("/api/");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);

  // --- URL / header / query budgets --------------------------------
  if (request.nextUrl.href.length > config.maxUrlLength) {
    logSecurityEvent({
      event: "request_url_too_long",
      level: "warn",
      requestId,
      route: pathname,
      method,
      status: 414,
    });
    return isApi
      ? errorResponse("uri_too_long", { requestId })
      : textResponse("Request URL is too long.", 414, requestId);
  }

  if (headerBytes(request.headers) > config.maxHeaderBytes) {
    logSecurityEvent({
      event: "request_headers_too_large",
      level: "warn",
      requestId,
      route: pathname,
      method,
      status: 431,
    });
    return isApi
      ? errorResponse("headers_too_large", { requestId })
      : textResponse("Request headers are too large.", 431, requestId);
  }

  const queryProblem = validateQueryBudget(
    request.nextUrl.searchParams,
    config.maxQueryParams,
    config.maxQueryValueLength,
  );
  if (queryProblem) {
    logSecurityEvent({
      event: "request_query_budget_exceeded",
      level: "warn",
      requestId,
      route: pathname,
      method,
      status: 400,
    });
    return isApi
      ? errorResponse("bad_request", { requestId })
      : textResponse("Invalid query string.", 400, requestId);
  }

  // --- Body size (Content-Length is advisory; Nginx enforces the rest) --
  const isMutation = MUTATION_METHODS.has(method);
  if (isMutation) {
    const lengthHeader = request.headers.get("content-length");
    const limit = isApi ? config.maxApiBodyBytes : config.maxMutationBodyBytes;
    if (lengthHeader) {
      const declared = Number(lengthHeader);
      if (!Number.isFinite(declared) || declared < 0) {
        return isApi
          ? errorResponse("bad_request", { requestId })
          : textResponse("Invalid request.", 400, requestId);
      }
      if (declared > limit) {
        logSecurityEvent({
          event: "request_body_too_large",
          level: "warn",
          requestId,
          route: pathname,
          method,
          status: 413,
        });
        return isApi
          ? errorResponse("payload_too_large", { requestId })
          : textResponse("Request payload is too large.", 413, requestId);
      }
    }
  }

  // --- Origin / CSRF (all unsafe methods, pages and APIs) -----------
  if (!isTrustedMutationOrigin(request, config)) {
    logSecurityEvent({
      event: "origin_rejected",
      level: "warn",
      requestId,
      route: pathname,
      method,
      status: 403,
      reason: "Untrusted or missing Origin on a state-changing request.",
    });
    return isApi
      ? errorResponse("forbidden", { requestId })
      : textResponse("Cross-origin request rejected.", 403, requestId);
  }

  // --- CORS preflight ------------------------------------------------
  if (isApi && isPreflight(request)) {
    const cors = corsForRequest(request, config);
    if (!cors.allowed) {
      logSecurityEvent({
        event: "cors_preflight_rejected",
        level: "warn",
        requestId,
        route: pathname,
        method,
        status: 403,
      });
      return errorResponse("forbidden", { requestId });
    }
    return new NextResponse(null, {
      status: 204,
      headers: {
        ...cors.headers,
        Allow: "GET, HEAD, OPTIONS",
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
  }

  // --- Rate limiting -------------------------------------------------
  const policyName = policyForPath(pathname, method);
  let rateLimitDecision = null;

  if (policyName) {
    const ip = getClientIp(request.headers, config);
    rateLimitDecision = await enforceRateLimit({
      policy: getRateLimitPolicy(policyName),
      ip,
      route: pathname,
      requestId,
    });

    if (!rateLimitDecision.allowed) {
      logSecurityEvent({
        event: "request_blocked",
        level: "warn",
        requestId,
        actor: actorForLog(ip, config.rateLimitSalt),
        route: pathname,
        method,
        status: rateLimitDecision.status,
        policy: rateLimitDecision.policy,
        reason: rateLimitDecision.reason,
      });
      const limited = createRateLimitResponse(rateLimitDecision, {
        requestId,
        json: isApi,
      });
      if (isApi) {
        const cors = corsForRequest(request, config);
        for (const [key, value] of Object.entries(cors.headers)) {
          limited.headers.set(key, value);
        }
      }
      return limited;
    }
  }

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  response.headers.set("X-Request-Id", requestId);

  if (isApi) {
    const cors = corsForRequest(request, config);
    for (const [key, value] of Object.entries(cors.headers)) {
      response.headers.set(key, value);
    }
    if (rateLimitDecision) applyRateLimitHeaders(response.headers, rateLimitDecision);
  }

  return response;
}

export const config = {
  matcher: [
    {
      source:
        "/((?!_next/static|_next/image|favicon.ico|icon.svg|.*\\.(?:png|jpg|jpeg|gif|webp|avif|ico|svg|css|js|map|woff2?|txt|xml)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
