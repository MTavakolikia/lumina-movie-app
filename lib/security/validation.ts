/* ============================================================
   Request validation schemas (Zod).

   Query parameters, ids and pagination are validated here before
   they reach a service, route handler or database/third-party API.
   ============================================================ */

import { z } from "zod";
import { sanitizeSearchQuery } from "@/lib/security/sanitization";

export const MAX_PAGE = 500;
export const MAX_QUERY_LENGTH = 80;

export const suggestQuerySchema = z.object({
  q: z
    .string()
    .max(400)
    .refine((value) => value.trim().length <= MAX_QUERY_LENGTH, {
      message: "Query is too long.",
    })
    .transform((value) => sanitizeSearchQuery(value)),
  type: z.enum(["movie", "tv"]).optional().default("movie"),
});

export type SuggestQuery = z.infer<typeof suggestQuerySchema>;

export const pageSchema = z.coerce.number().int().min(1).max(MAX_PAGE);

export const mediaIdSchema = z.coerce
  .number()
  .int()
  .positive()
  .max(2_147_483_647);

export const mediaTypeSchema = z.enum(["movie", "tv"]);

export const searchTypeSchema = z.enum(["all", "movie", "tv"]);

export const trendingWindowSchema = z.enum(["day", "week"]);

/** Reads a single search-param value; duplicates resolve to the first. */
export function readSingle(
  searchParams: { get(name: string): string | null },
  name: string,
): string | null {
  return searchParams.get(name);
}

export function parsePage(value: string | null): number {
  const parsed = pageSchema.safeParse(value ?? "1");
  return parsed.success ? parsed.data : 1;
}

export function parseMediaId(value: string): number | null {
  const parsed = mediaIdSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function isJsonRequest(request: Request): boolean {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  return contentType.split(";")[0]?.trim() === "application/json";
}

/**
 * Enforces a maximum number of query parameters and value length.
 * Returns an error string rather than throwing.
 */
export function validateQueryBudget(
  searchParams: URLSearchParams,
  maxParams: number,
  maxValueLength: number,
): string | null {
  let count = 0;
  for (const [key, value] of searchParams) {
    count += 1;
    if (count > maxParams) return "Too many query parameters.";
    if (key.length > 64 || value.length > maxValueLength) return "Query parameter is too long.";
  }
  return null;
}
