// Reading every page of a paged GitHub listing. Pure: the caller fetches.

/**
 * All items of a listing, page by page from 1, until a page comes back with
 * fewer than `size` items. With `limit`, the most items the API will list,
 * throws on reaching it, since there may be more that it doesn't show.
 */
export async function allPages<T>(
  fetchPage: (page: number) => Promise<readonly T[]>,
  size: number,
  limit = Infinity,
): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; ; page++) {
    const items = await fetchPage(page);
    out.push(...items);
    if (out.length >= limit) throw new Error(`GitHub lists at most ${limit} items here; there may be more`);
    if (items.length < size) return out;
  }
}
