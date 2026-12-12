/**
 * The ORDER BY of a paged list. `sortBy` comes straight from the query string, so it is only
 * honoured when it names one of the list's own sortable columns; anything else falls back to
 * the list's natural order (an unknown field would otherwise reach Prisma and fail the request).
 * A trailing `id` keeps the order stable, so rows with equal values never swap between pages.
 */
export function listOrderBy(
  q: { sortBy?: string; sortDir: 'asc' | 'desc' },
  allowed: readonly string[],
  fallback: string,
  fallbackDir: 'asc' | 'desc',
): Array<Record<string, 'asc' | 'desc'>> {
  const key = q.sortBy && allowed.includes(q.sortBy) ? q.sortBy : null;
  return [{ [key ?? fallback]: key ? q.sortDir : fallbackDir }, { id: 'asc' }];
}
