/* ============================================================
   Sanitised error responses and a typed security error.

   Public responses never include stack traces, upstream payloads,
   Redis details or internal paths.
   ============================================================ */

import { NextResponse } from "next/server";

export type PublicErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "method_not_allowed"
  | "payload_too_large"
  | "uri_too_long"
  | "headers_too_large"
  | "rate_limited"
  | "service_unavailable"
  | "internal_error";

const MESSAGES: Record<PublicErrorCode, { status: number; message: string }> = {
  bad_request: { status: 400, message: "The request was invalid." },
  unauthorized: { status: 401, message: "Authentication is required." },
  forbidden: { status: 403, message: "You do not have permission to do that." },
  not_found: { status: 404, message: "The requested resource was not found." },
  method_not_allowed: { status: 405, message: "This method is not allowed." },
  payload_too_large: { status: 413, message: "The request payload is too large." },
  uri_too_long: { status: 414, message: "The request URL is too long." },
  headers_too_large: { status: 431, message: "Request headers are too large." },
  rate_limited: { status: 429, message: "Too many requests. Please try again later." },
  service_unavailable: { status: 503, message: "This service is temporarily unavailable." },
  internal_error: { status: 500, message: "An unexpected error occurred." },
};

export class SecurityError extends Error {
  readonly code: PublicErrorCode;
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(code: PublicErrorCode, options: { retryAfterSeconds?: number } = {}) {
    super(MESSAGES[code].message);
    this.name = "SecurityError";
    this.code = code;
    this.status = MESSAGES[code].status;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export interface ErrorResponseOptions {
  requestId: string;
  headers?: Record<string, string>;
  retryAfterSeconds?: number;
}

export function errorResponse(
  code: PublicErrorCode,
  options: ErrorResponseOptions,
): NextResponse {
  const { status, message } = MESSAGES[code];
  const headers: Record<string, string> = {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-Request-Id": options.requestId,
    ...options.headers,
  };
  if (options.retryAfterSeconds) {
    headers["Retry-After"] = String(options.retryAfterSeconds);
  }

  return NextResponse.json(
    { error: { code, message }, requestId: options.requestId },
    { status, headers },
  );
}

export function publicMessageFor(code: PublicErrorCode): string {
  return MESSAGES[code].message;
}
