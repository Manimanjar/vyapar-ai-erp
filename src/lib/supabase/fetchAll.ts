export interface RangePageResult<T> {
  data: T[] | null;
  error: { message: string } | null;
}

export interface RangeQuery<T> extends PromiseLike<RangePageResult<T>> {
  range(from: number, to: number): RangeQuery<T>;
}

export const SUPABASE_PAGE_SIZE = 1000;

/**
 * Fetches every row of a Supabase/PostgREST query by paging with `.range()`.
 * PostgREST caps a single response (default 1000 rows), so exports and
 * reports must paginate to avoid silently truncating data.
 *
 * Callers must apply a stable `.order(...)` before paging.
 */
export async function fetchAllRows<T>(
  buildQuery: () => RangeQuery<T>,
  pageSize: number = SUPABASE_PAGE_SIZE
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) {
      throw new Error(error.message || "Failed to load data");
    }
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return rows;
}

export function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  const step = Math.max(1, Math.floor(size));
  for (let i = 0; i < items.length; i += step) {
    chunks.push(items.slice(i, i + step));
  }
  return chunks;
}
