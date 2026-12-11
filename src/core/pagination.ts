import type { PaginatedResult, CollectedResult } from "./types.js";

export interface PaginationOptions {
  all?: boolean;
  max_items?: number;
  page?: string;
}

export async function collectPages<T>(
  fetchPage: (page?: string) => Promise<PaginatedResult<T>>,
  options: PaginationOptions,
): Promise<CollectedResult<T>> {
  if (options.max_items !== undefined && (!options.all || !Number.isSafeInteger(options.max_items) || options.max_items <= 0)) {
    throw new Error("invalid max_items: requires all=true and a positive safe integer");
  }
  if (!options.all) return fetchPage(options.page);
  const limit = options.max_items ?? 1000;
  const items: T[] = [];
  const seen = new Set<string>();
  let page = options.page;
  let pages = 0;
  while (true) {
    const key = page ?? "";
    if (seen.has(key)) return { items, hasMore: true, next: page, complete: false, reason: "repeated_cursor" };
    seen.add(key);
    let result: PaginatedResult<T>;
    try { result = await fetchPage(page); }
    catch (error) {
      if (pages === 0) throw error;
      return { items, hasMore: true, next: page, complete: false, reason: "fetch_failed", error: error instanceof Error ? error.message : String(error) };
    }
    pages++;
    const remaining = limit - items.length;
    items.push(...result.items.slice(0, remaining));
    if (result.items.length > remaining) {
      return { items, hasMore: true, complete: false, reason: "max_items", continuation: { page, offset: remaining } };
    }
    if (!result.hasMore && !result.next) return { items, hasMore: false, complete: true };
    if (!result.next) return { items, hasMore: true, complete: false, reason: "missing_cursor" };
    page = result.next;
    if (items.length >= limit) return { items, hasMore: true, next: page, complete: false, reason: "max_items" };
    if (pages >= 1000) return { items, hasMore: true, next: page, complete: false, reason: "page_limit" };
  }
}
