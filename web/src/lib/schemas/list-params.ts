import { z } from 'zod';
import { MAX_SEARCH_LENGTH } from '@/lib/search-limits';

/**
 * Input schemas for the list pages and their searches — Rule 3 boundary.
 *
 * URL params: Next.js resolves a repeated query param (`?page=1&page=2`) to
 * `string[]`, not `string`. A hand-typed or shared link must not throw, so
 * every field is normalized through `singleParam` before validation. First
 * occurrence wins. Every field degrades to its default instead of throwing: a
 * malformed param yields the unfiltered list, never a 500. That is safe because
 * the DAL scopes every row to the caller regardless of what the URL asked for.
 *
 * A search term is often a patient's name, so it is never a URL param: request
 * logs, the CDN and browser history all record URLs. It goes to a Server Action
 * in the request body.
 */

export { MAX_SEARCH_LENGTH };

/**
 * Accept the `string | string[] | undefined` that Next.js actually delivers,
 * collapsing a repeated param to its first occurrence before validation.
 */
export function singleParam<T extends z.ZodType>(
  schema: T
): z.ZodPreprocess<T> {
  return z.preprocess(
    (value): unknown => (Array.isArray(value) ? value[0] : value),
    schema
  );
}

/** `?page=` — the param shared by /dashboard/notes and /dashboard/patients. */
export const listPageParamsSchema = z.object({
  page: singleParam(z.coerce.number().int().min(1)).catch(1),
});

/**
 * Body of a list search. The term reaches SQL as an unindexed leading-wildcard
 * ILIKE that runs in both the count and the list query, so it is length-capped.
 */
export const listSearchSchema = z.object({
  query: z.string().trim().min(1).max(MAX_SEARCH_LENGTH),
  page: z.coerce.number().int().min(1),
});
