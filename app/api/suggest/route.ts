import { NextResponse, type NextRequest } from "next/server";
import { search } from "@/services/tmdb";
import { getSecurityConfig } from "@/lib/security/config";
import { corsForRequest } from "@/lib/security/cors";
import { errorResponse } from "@/lib/security/errors/security-errors";
import { actorForLog, getClientIp } from "@/lib/security/ip-address";
import { logSecurityEvent } from "@/lib/security/logging/security-logger";
import {
  applyRateLimitHeaders,
  createRateLimitResponse,
  enforceRateLimit,
  getRateLimitPolicy,
} from "@/lib/security/rate-limit";
import { getRequestId } from "@/lib/security/request-id";
import { suggestQuerySchema } from "@/lib/security/validation";

/* ============================================================
   Search suggestions — a tiny server proxy so the TMDb token
   never reaches the browser. Titles only; no personal data.

   Treated as a fully public endpoint: independent validation,
   rate limiting, sanitised errors and bounded upstream work.
   ============================================================ */

export const runtime = "nodejs";
export const maxDuration = 10;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const requestId = getRequestId(request);
  const config = getSecurityConfig();
  const cors = corsForRequest(request, config);

  const ip = getClientIp(request.headers, config);
  const decision = await enforceRateLimit({
    policy: getRateLimitPolicy("searchApi"),
    ip,
    route: "/api/suggest",
    requestId,
  });

  if (!decision.allowed) {
    logSecurityEvent({
      event: "request_blocked",
      level: "warn",
      requestId,
      actor: actorForLog(ip, config.rateLimitSalt),
      route: "/api/suggest",
      method: "GET",
      status: decision.status,
      policy: decision.policy,
      reason: decision.reason,
    });
    const limited = createRateLimitResponse(decision, { requestId, json: true });
    for (const [key, value] of Object.entries(cors.headers)) limited.headers.set(key, value);
    return limited;
  }

  const parsed = suggestQuerySchema.safeParse({
    q: request.nextUrl.searchParams.get("q") ?? "",
    type: request.nextUrl.searchParams.get("type") ?? undefined,
  });

  if (!parsed.success) {
    logSecurityEvent({
      event: "invalid_request",
      level: "warn",
      requestId,
      actor: actorForLog(ip, config.rateLimitSalt),
      route: "/api/suggest",
      method: "GET",
      status: 400,
      reason: "Invalid query parameters.",
    });
    const response = errorResponse("bad_request", { requestId });
    for (const [key, value] of Object.entries(cors.headers)) response.headers.set(key, value);
    return response;
  }

  const { q, type } = parsed.data;
  if (q.length < 2) {
    return NextResponse.json(
      { results: [], unavailable: false },
      {
        headers: {
          ...cors.headers,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Request-Id": requestId,
        },
      },
    );
  }

  try {
    const data = await search(q, type, 1);
    const results = data.results.slice(0, 6).map((item) => ({
      id: item.id,
      mediaType: item.mediaType,
      title: item.title,
      posterPath: item.posterPath,
      releaseDate: item.releaseDate,
      voteAverage: item.voteAverage,
    }));

    const headers = new Headers({
      ...cors.headers,
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "X-Request-Id": requestId,
      Vary: "Accept-Encoding",
      // Never cache an upstream outage; cache healthy suggestions briefly
      // so a cache-busting query flood cannot multiply TMDb traffic.
      "Cache-Control": data.unavailable
        ? "no-store"
        : "public, max-age=0, s-maxage=30, stale-while-revalidate=120",
    });
    applyRateLimitHeaders(headers, decision);

    return NextResponse.json({ results, unavailable: data.unavailable }, { headers });
  } catch (error) {
    logSecurityEvent({
      event: "suggest_upstream_failure",
      level: "error",
      requestId,
      route: "/api/suggest",
      method: "GET",
      status: 503,
      errorCode: error instanceof Error ? error.name : "unknown",
    });
    const response = errorResponse("service_unavailable", {
      requestId,
      headers: cors.headers,
      retryAfterSeconds: 30,
    });
    return response;
  }
}

export async function OPTIONS(request: NextRequest): Promise<NextResponse> {
  const requestId = getRequestId(request);
  const cors = corsForRequest(request, getSecurityConfig());
  if (!cors.allowed) {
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
