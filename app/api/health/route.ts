import { NextResponse } from "next/server";
import { isProduction } from "@/lib/security/config";
import { checkRateLimitHealth } from "@/lib/security/rate-limit";
import { getRequestId } from "@/lib/security/request-id";

/* ============================================================
   Liveness/readiness endpoint.

   Always returns HTTP 200 so a Redis outage does not remove every
   application instance from the load balancer; the body reports
   `degraded` for alerting. No URLs, versions or secret material.
   ============================================================ */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<NextResponse> {
  const requestId = getRequestId(request);
  const rateLimit = await checkRateLimitHealth();

  // In production, anything other than a healthy distributed limiter is
  // degraded: public pages fall back to local limits and sensitive
  // endpoints (API/search) fail closed.
  const degraded =
    rateLimit.backend === "unavailable" ||
    (isProduction() && !rateLimit.distributed);

  return NextResponse.json(
    {
      status: degraded ? "degraded" : "ok",
      checks: {
        application: "ok",
        rateLimit: rateLimit.backend,
        sensitiveEndpoints: rateLimit.sensitiveEndpoints,
      },
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": requestId,
      },
    },
  );
}
