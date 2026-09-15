import { describe, expect, it, vi } from "vitest";
import {
  executeIdempotent,
  computeKeyHash,
  computeRequestHash,
  isExpired,
  UniqueViolationError,
  type IdempotencyAdapter,
  type IdempotencyRecord,
} from "./index.js";
import { Conflict } from "../errors/index.js";

function makeAdapter(records = new Map<string, IdempotencyRecord>()): {
  adapter: IdempotencyAdapter;
  records: Map<string, IdempotencyRecord>;
  inserted: IdempotencyRecord[];
} {
  const inserted: IdempotencyRecord[] = [];
  return {
    records,
    inserted,
    adapter: {
      async findByKeyHash(h) {
        return records.get(h) ?? null;
      },
      async insert(data) {
        if (records.has(data.keyHash)) throw new UniqueViolationError();
        const rec = { ...data, createdAt: new Date(0) };
        records.set(data.keyHash, rec);
        inserted.push(rec);
      },
      async deleteByKeyHash(h) {
        records.delete(h);
      },
    },
  };
}

/** Catalyst values mirroring the real seed constant. */
const USER = "user-1";
const OP = "contracts.create";
const KEY = "ik-abc";

describe("computeKeyHash / computeRequestHash", () => {
  it("scopes keyHash by userId + operation", () => {
    const base = computeKeyHash(USER, OP, KEY);
    expect(computeKeyHash(USER, OP, KEY)).toBe(base);
    expect(computeKeyHash("user-2", OP, KEY)).not.toBe(base);
    expect(computeKeyHash(USER, "contracts.accept", KEY)).not.toBe(base);
    expect(computeKeyHash(USER, OP, "other-key")).not.toBe(base);
  });

  it("requestHash is deterministic for identical payloads and distinct otherwise", () => {
    const body = { gig: "g-1", price: "100.00" };
    expect(computeRequestHash(body)).toBe(computeRequestHash({ ...body }));
    expect(computeRequestHash(body)).not.toBe(computeRequestHash({ gig: "g-2" }));
  });
});

describe("executeIdempotent", () => {
  it("runs once on first call and returns executed result", async () => {
    const { adapter } = makeAdapter();
    const run = vi.fn(async () => ({ statusCode: 201, body: { id: "c-1", status: "Proposal" } }));

    const res = await executeIdempotent({
      key: KEY,
      userId: USER,
      operation: OP,
      requestHash: computeRequestHash({ gig: "g-1" }),
      adapter,
      run,
    });

    expect(res).toEqual({ outcome: "executed", statusCode: 201, body: { id: "c-1", status: "Proposal" } });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("replays the stored response on identical retry without re-running", async () => {
    const { adapter } = makeAdapter();
    const run = vi.fn(async () => ({ statusCode: 201, body: { id: "c-1", status: "Proposal" } }));
    const reqHash = computeRequestHash({ gig: "g-1" });

    const first = await executeIdempotent({
      key: KEY,
      userId: USER,
      operation: OP,
      requestHash: reqHash,
      adapter,
      run,
    });
    const second = await executeIdempotent({
      key: KEY,
      userId: USER,
      operation: OP,
      requestHash: reqHash,
      adapter,
      run,
    });

    expect(first.outcome).toBe("executed");
    expect(second).toEqual({ outcome: "replayed", statusCode: 201, body: { id: "c-1", status: "Proposal" } });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("throws 409 Conflict when the same key carries a different payload", async () => {
    const { adapter } = makeAdapter();
    const run = vi.fn(async () => ({ statusCode: 201, body: { id: "c-1" } }));

    await executeIdempotent({
      key: KEY,
      userId: USER,
      operation: OP,
      requestHash: computeRequestHash({ gig: "g-1" }),
      adapter,
      run,
    });

    await expect(
      executeIdempotent({
        key: KEY,
        userId: USER,
        operation: OP,
        requestHash: computeRequestHash({ gig: "g-2" }),
        adapter,
        run,
      }),
    ).rejects.toBeInstanceOf(Conflict);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it("treats an expired record as a miss (lazy delete + re-run)", async () => {
    const { adapter, records } = makeAdapter();
    const run = vi.fn(async () => ({ statusCode: 201, body: { attempt: 1 } }));
    const reqHash = computeRequestHash({ gig: "g-1" });
    const now = new Date("2026-01-01T00:00:00Z");

    // Seed an already-expired record for the same key.
    const expiredHash = computeKeyHash(USER, OP, KEY);
    records.set(expiredHash, {
      keyHash: expiredHash,
      userId: USER,
      operation: OP,
      requestHash: reqHash,
      statusCode: 201,
      responseBody: JSON.stringify({ attempt: "old" }),
      expiresAt: new Date(now.getTime() - 1000),
      createdAt: new Date(now.getTime() - 86_400_000),
    });

    const res = await executeIdempotent({
      key: KEY,
      userId: USER,
      operation: OP,
      requestHash: reqHash,
      adapter,
      run,
      now,
    });

    expect(res.outcome).toBe("executed");
    expect(run).toHaveBeenCalledTimes(1);
    expect(records.has(expiredHash)).toBe(true); // re-inserted (not a delete-only verdict)
  });

  it("keeps a fresh record fresh (not expired) and isExpired flags past TTL", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const rec = {
      keyHash: "h",
      userId: USER,
      operation: OP,
      requestHash: "r",
      statusCode: 201,
      responseBody: "{}",
      expiresAt: new Date(now.getTime() + 86_400_000),
      createdAt: now,
    };
    expect(isExpired(rec, now)).toBe(false);
    expect(isExpired({ ...rec, expiresAt: new Date(now.getTime() - 1) }, now)).toBe(true);
  });

  it("falls back to the stored reply on concurrent-insert unique violation", async () => {
    // Adapter whose insert fails once (simulating a concurrent winner).
    const records = new Map<string, IdempotencyRecord>();
    const { adapter } = makeAdapter(records);
    let failed = false;
    const racyAdapter: IdempotencyAdapter = {
      ...adapter,
      async insert(data) {
        if (!failed) {
          // Concurrent winner lands first.
          const winnerHash = data.keyHash;
          records.set(winnerHash, {
            ...data,
            statusCode: 200,
            responseBody: JSON.stringify({ id: "winner", status: "Active" }),
            createdAt: new Date(),
          });
          failed = true;
          throw new UniqueViolationError();
        }
        adapter.insert(data);
      },
    };

    const run = vi.fn(async () => ({ statusCode: 200, body: { id: "loser" } }));
    const reqHash = computeRequestHash({ gig: "g-1" });

    const res = await executeIdempotent({
      key: KEY,
      userId: USER,
      operation: OP,
      requestHash: reqHash,
      adapter: racyAdapter,
      run,
    });

    expect(res).toEqual({ outcome: "replayed", statusCode: 200, body: { id: "winner", status: "Active" } });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("throws 409 when the concurrent winner used a different payload", async () => {
    const records = new Map<string, IdempotencyRecord>();
    const { adapter } = makeAdapter(records);
    const racyAdapter: IdempotencyAdapter = {
      ...adapter,
      async insert(data) {
        const winnerHash = data.keyHash;
        records.set(winnerHash, {
          ...data,
          requestHash: computeRequestHash({ gig: "DIFFERENT" }),
          statusCode: 200,
          responseBody: "{}",
          createdAt: new Date(),
        });
        throw new UniqueViolationError();
      },
    };

    const run = vi.fn(async () => ({ statusCode: 201, body: {} }));

    await expect(
      executeIdempotent({
        key: KEY,
        userId: USER,
        operation: OP,
        requestHash: computeRequestHash({ gig: "g-1" }),
        adapter: racyAdapter,
        run,
      }),
    ).rejects.toBeInstanceOf(Conflict);
  });

  it("rejects a blank key", async () => {
    const { adapter } = makeAdapter();
    const run = vi.fn(async () => ({ statusCode: 201, body: {} }));
    await expect(
      executeIdempotent({ key: "   ", userId: USER, operation: OP, requestHash: "r", adapter, run }),
    ).rejects.toThrow(/must not be blank/);
  });
});
