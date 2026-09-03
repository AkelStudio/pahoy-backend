import { describe, expect, it, vi } from "vitest";
import {
  makeApplyOptimisticUpdate,
  parseIfMatch,
  setETag,
  type OptimisticModel,
} from "./index.js";
import {
  BadRequest,
  NotFound,
  PreconditionFailed,
  PreconditionRequired,
} from "../errors/index.js";

interface Gig extends Record<string, unknown> {
  id: string;
  name: string;
  price: string;
  version: number;
}

function makeModel(initial: Record<string, Gig>): {
  model: OptimisticModel<Gig>;
  rows: Map<string, Gig>;
} {
  const rows = new Map(Object.entries(initial));
  const omit = <T extends Record<string, unknown>>(obj: T, keys: string[]): Partial<T> => {
    const out = { ...obj };
    for (const key of keys) delete out[key];
    return out;
  };
  const model: OptimisticModel<Gig> = {
    async updateMany(args) {
      const row = rows.get(args.where.id);
      if (!row || row.version !== args.where.version) return { count: 0 };
      const changes = omit(args.data as Record<string, unknown>, ["id", "version"]);
      const next: Gig = { ...row, ...changes, version: row.version + 1 };
      rows.set(row.id, next);
      return { count: 1 };
    },
    async findUnique({ where }) {
      return rows.get(where.id) ?? null;
    },
  };
  return { model, rows };
}

describe("parseIfMatch", () => {
  it("returns the integer version for a plain number", () => {
    expect(parseIfMatch("7")).toBe(7);
  });

  it("accepts a `v`-prefixed ETag", () => {
    expect(parseIfMatch("v7")).toBe(7);
  });

  it("accepts a quoted ETag", () => {
    expect(parseIfMatch('"v7"')).toBe(7);
  });

  it("throws 428 PreconditionRequired when missing", () => {
    expect(() => parseIfMatch(undefined)).toThrow(PreconditionRequired);
    expect(() => parseIfMatch("")).toThrow(PreconditionRequired);
    expect(() => parseIfMatch("   ")).toThrow(PreconditionRequired);
  });

  it("throws 400 BadRequest when malformed", () => {
    expect(() => parseIfMatch("abc")).toThrow(BadRequest);
    expect(() => parseIfMatch("7.5")).toThrow(BadRequest);
    expect(() => parseIfMatch("-1")).toThrow(BadRequest);
    expect(() => parseIfMatch("*")).toThrow(BadRequest);
    expect(() => parseIfMatch("v7x")).toThrow(BadRequest);
  });
});

describe("setETag", () => {
  it("produces `v<version>`", () => {
    expect(setETag(1)).toBe("v1");
    expect(setETag(42)).toBe("v42");
  });
});

describe("makeApplyOptimisticUpdate", () => {
  it("increments version and returns the updated row on success", async () => {
    const { model, rows } = makeModel({
      "gig-1": { id: "gig-1", name: "Logo", price: "1500.00", version: 3 },
    });
    const apply = makeApplyOptimisticUpdate<Gig>(model);

    const updated = await apply("gig-1", 3, { name: "Branding", price: "2200.00" });
    expect(updated).toEqual({ id: "gig-1", name: "Branding", price: "2200.00", version: 4 });
    expect(rows.get("gig-1")!.version).toBe(4);
    // version is not settable via changes
    expect(updated.version).toBe(4);
  });

  it("throws 412 PreconditionFailed with currentVersion on version mismatch", async () => {
    const { model } = makeModel({
      "gig-1": { id: "gig-1", name: "Logo", price: "1500.00", version: 5 },
    });
    const apply = makeApplyOptimisticUpdate<Gig>(model);

    try {
      await apply("gig-1", 3, { name: "Branding" }); // stale version 3
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PreconditionFailed);
      expect((err as PreconditionFailed).status).toBe(412);
      expect((err as PreconditionFailed).code).toBe("PRECONDITION_FAILED");
      expect((err as PreconditionFailed).currentVersion).toBe(5);
    }
  });

  it("throws 404 NotFound when the row is gone", async () => {
    const { model } = makeModel({});
    const apply = makeApplyOptimisticUpdate<Gig>(model);

    await expect(apply("missing", 1, { name: "x" })).rejects.toBeInstanceOf(NotFound);
  });

  it("invokes updateMany with the version increment", async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const findUnique = vi.fn(async () => ({ id: "g", name: "n", price: "1", version: 2 }));
    const model: OptimisticModel<Gig> = { updateMany, findUnique };

    await makeApplyOptimisticUpdate<Gig>(model)("g", 1, { name: "n2" });

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "g", version: 1 },
      data: { name: "n2", version: { increment: 1 } },
    });
    expect(findUnique).toHaveBeenCalledWith({ where: { id: "g" } });
  });
});