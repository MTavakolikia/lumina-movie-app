/* ============================================================
   Request correlation ids.
   ============================================================ */

import { randomUUID } from "node:crypto";

const VALID_ID = /^[A-Za-z0-9_-]{8,64}$/;

export function newRequestId(): string {
  return randomUUID();
}

/**
 * Reads the proxy-generated id. The proxy always overwrites this header,
 * but validation keeps direct route invocation and tests honest.
 */
export function getRequestId(request: { headers: Headers }): string {
  const incoming = request.headers.get("x-request-id");
  return incoming && VALID_ID.test(incoming) ? incoming : newRequestId();
}
