import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "../constants.js";

/**
 * Page-number pagination helpers (design §3.1).
 * Collections → `{ data, meta }` with `meta = { page, pageSize, total, totalPages }`.
 */

export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface PageResult<T> {
  data: T[];
  meta: PageMeta;
}

/** Build a PageResult around a data slice + the total row count. */
export function buildPageResult<T>(data: T[], total: number, page: number, pageSize: number): PageResult<T> {
  return {
    data,
    meta: {
      page,
      pageSize,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
    },
  };
}

/**
 * Cursor pagination (append-only chat streams, design §3.1).
 * `{ data, meta: { nextCursor } }`. `afterId` is the last seen id (exclusive);
 * returns rows AFTER it, newest-first. `nextCursor` is null when no more rows.
 */
export interface CursorMeta {
  nextCursor: string | null;
}

export interface CursorResult<T> {
  data: T[];
  meta: CursorMeta;
}

/**
 * Build a cursor result. Pass items already fetched newest-first with a
 * `limit = pageSize + 1` so that `hasMore` is derivable from the extra row.
 */
export function buildCursorResult<T extends { id: string }>(
  items: T[],
  pageSize: number,
): CursorResult<T> {
  const hasMore = items.length > pageSize;
  const data = hasMore ? items.slice(0, pageSize) : items;
  const nextCursor = data.length > 0 && hasMore ? data[data.length - 1]!.id : null;
  return { data, meta: { nextCursor } };
}

export interface PageInput {
  page?: number;
  pageSize?: number;
}

/** Normalize + clamp pagination inputs to valid page-number params. */
export function normalizePage({ page = 1, pageSize = DEFAULT_PAGE_SIZE }: PageInput = {}): {
  page: number;
  pageSize: number;
  offset: number;
} {
  const safePage = Number.isInteger(page) && page! > 0 ? page! : 1;
  const safeSize = Number.isInteger(pageSize) && pageSize! > 0 ? Math.min(pageSize!, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
  return { page: safePage, pageSize: safeSize, offset: (safePage - 1) * safeSize };
}