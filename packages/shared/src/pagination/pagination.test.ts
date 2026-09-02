import { describe, expect, it } from "vitest";
import {
  buildCursorResult,
  buildPageResult,
  normalizePage,
} from "./index.js";
import {
  ANONYMOUS_USER_ID,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
} from "../constants.js";
import {
  CONTRACT_STATUSES,
  PRICE_TYPES,
  contractStatusSchema,
  priceTypeSchema,
} from "../enums.js";

describe("page-number pagination", () => {
  const items = Array.from({ length: 123 }, (_, i) => `item-${i + 1}`);

  it("builds { data, meta } with totalPages", () => {
    const page1 = buildPageResult(items.slice(0, 20), 123, 1, 20);
    expect(page1.data).toHaveLength(20);
    expect(page1.data[0]).toBe("item-1");
    expect(page1.data[19]).toBe("item-20");
    expect(page1.meta).toEqual({ page: 1, pageSize: 20, total: 123, totalPages: 7 });
  });

  it("computes totalPages = 0 when total is 0", () => {
    const empty = buildPageResult<string>([], 0, 1, 20);
    expect(empty.meta.totalPages).toBe(0);
  });

  it("normalizePage applies defaults and clamps", () => {
    expect(normalizePage()).toEqual({ page: 1, pageSize: 20, offset: 0 });
    expect(normalizePage({ page: 3, pageSize: 10 })).toEqual({ page: 3, pageSize: 10, offset: 20 });
    expect(normalizePage({ pageSize: 500 })).toEqual({ page: 1, pageSize: 100, offset: 0 });
    expect(normalizePage({ page: 0 })).toEqual({ page: 1, pageSize: 20, offset: 0 });
  });
});

describe("cursor pagination", () => {
  it("returns max pageSize items + nextCursor when more rows exist", () => {
    const rows = Array.from({ length: 21 }, (_, i) => ({ id: `m${i}`, content: String(i) }));
    const res = buildCursorResult(rows, 20);
    expect(res.data).toHaveLength(20);
    expect(res.meta.nextCursor).toBe("m19");
  });

  it("returns nextCursor null when no more rows", () => {
    const rows = Array.from({ length: 15 }, (_, i) => ({ id: `m${i}` }));
    const res = buildCursorResult(rows, 20);
    expect(res.data).toHaveLength(15);
    expect(res.meta.nextCursor).toBeNull();
  });

  it("returns empty data + null cursor for no rows", () => {
    const res = buildCursorResult<{ id: string }>([], 20);
    expect(res).toEqual({ data: [], meta: { nextCursor: null } });
  });
});

describe("enums + constants", () => {
  it("contract statuses are the English set", () => {
    expect(CONTRACT_STATUSES).toEqual([
      "Proposal",
      "Active",
      "Concluded",
      "Confirmed",
      "Dispute",
      "Canceled",
    ]);
    expect(contractStatusSchema.safeParse("Proposal").success).toBe(true);
    expect(contractStatusSchema.safeParse("Propuesta").success).toBe(false);
  });

  it("price types are the English set", () => {
    expect(PRICE_TYPES).toEqual(["Fixed", "Hourly"]);
    expect(priceTypeSchema.safeParse("Fixed").success).toBe(true);
    expect(priceTypeSchema.safeParse("Fijo").success).toBe(false);
  });

  it("ANONYMOUS_USER_ID matches the seeded UUID", () => {
    expect(ANONYMOUS_USER_ID).toBe("00000000-0000-4000-8000-000000000001");
  });

  it("DEFAULT_PAGE_SIZE is wired from constants", () => {
    expect(DEFAULT_PAGE_SIZE).toBe(20);
    expect(MAX_PAGE_SIZE).toBe(100);
  });
});