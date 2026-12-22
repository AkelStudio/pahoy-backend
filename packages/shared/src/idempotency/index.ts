import { createHash } from "node:crypto";
import { Conflict } from "../errors/index.js";

/**
 * Idempotency service (design §4.4, F-IDEM-1/2).
 *
 * Flow:
 * 1. `keyHash = sha256(<userId>\u0000<operation>\u0000<key>)` — scoped to the
 *    user + operation and unique within it (matches the `IdempotencyKey.keyHash`
 *    unique constraint).
 * 2. `findUnique(keyHash)`:
 *    - hit + same `requestHash` → replay stored statusCode/responseBody.
 *    - hit + different `requestHash` → 409 Conflict (key reused with a
 *      different payload).
 *    - hit but expired → lazy delete + treat as miss.
 * 3. miss → `run()` the handler, persist the record with TTL; on a unique
 *    violation (concurrent same-key insert) re-read and replay the stored reply.
 * 4. Housekeeping: `deleteByKeyHash` on expiry (lazily).
 *
 * The package does not import the generated Prisma client; the adapter is
 * provided by the composition root (packages/db) — same pattern as OCC.
 */

export interface IdempotencyRecord {
  keyHash: string;
  userId: string;
  operation: string;
  requestHash: string;
  statusCode: number | null;
  responseBody: string | null;
  expiresAt: Date;
  createdAt: Date;
}

/** Minimal store adapter over an IdempotencyKey-like table. */
export interface IdempotencyAdapter {
  findByKeyHash(keyHash: string): Promise<IdempotencyRecord | null>;
  /** Insert a new record. Throws `UniqueViolationError` on keyHash conflict. */
  insert(data: Omit<IdempotencyRecord, "createdAt">): Promise<void>;
  deleteByKeyHash(keyHash: string): Promise<void>;
}

/** Thrown by an adapter when a unique constraint rejects an insert. */
export class UniqueViolationError extends Error {
  constructor(message = "duplicate idempotency key") {
    super(message);
    this.name = "UniqueViolationError";
  }
}

/** Hex sha-256 of an arbitrary payload. */
export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Compute the storage key for a client-supplied idempotency key, scoped by
 * `userId` + `operation` (design §4.4).
 */
export function computeKeyHash(userId: string, operation: string, key: string): string {
  return sha256Hex([userId, operation, key.trim()].join("\u0000"));
}

/**
 * Compute a deterministic request hash over the JSON payload. Used to detect
 * "same key but different payload → 409": identical retries hash identically
 * and replay; different payloads hash differently and conflict.
 */
export function computeRequestHash(payload: unknown): string {
  return sha256Hex(JSON.stringify(payload ?? null));
}

/** Whether a record is past its TTL. */
export function isExpired(record: IdempotencyRecord, now: Date = new Date()): boolean {
  return record.expiresAt.getTime() <= now.getTime();
}

export const DEFAULT_IDEMPOTENCY_TTL_SECONDS = 86_400; // 24h (~ F-IDEM-2)

export type ExecuteResult =
  | { outcome: "replayed"; statusCode: number; body: unknown }
  | { outcome: "executed"; statusCode: number; body: unknown };

export interface ExecuteIdempotentParams {
  /** Client-supplied `Idempotency-Key` header. */
  key: string;
  userId: string;
  /** Stable operation slug, e.g. `contracts.create`, `chat.message.send`. */
  operation: string;
  /** Canonical hash of the request (payload) to detect reuse-with-different-body. */
  requestHash: string;
  adapter: IdempotencyAdapter;
  /** Handler executed only on a miss. */
  run: () => Promise<{ statusCode: number; body: unknown }>;
  now?: Date;
  ttlSeconds?: number;
}

/**
 * Execute an idempotent mutation per design §4.4. Returns the executed result
 * or a replayed stored result; throws `Conflict` when the same key carries a
 * different payload.
 */
export async function executeIdempotent(params: ExecuteIdempotentParams): Promise<ExecuteResult> {
  const {
    key,
    userId,
    operation,
    requestHash,
    adapter,
    run,
    now = new Date(),
    ttlSeconds = DEFAULT_IDEMPOTENCY_TTL_SECONDS,
  } = params;

  if (!key.trim()) {
    throw new Error("Idempotency-Key must not be blank");
  }

  const keyHash = computeKeyHash(userId, operation, key);
  const existing = await adapter.findByKeyHash(keyHash);

  if (existing && !isExpired(existing, now)) {
    if (existing.requestHash !== requestHash) {
      throw new Conflict("Idempotency-Key was already used with a different request payload");
    }
    return {
      outcome: "replayed",
      statusCode: existing.statusCode ?? 0,
      body: existing.responseBody != null ? JSON.parse(existing.responseBody) : null,
    };
  }

  // Lazy housekeeping (design §4.4): drop the expired row so the hash is free.
  if (existing && isExpired(existing, now)) {
    await adapter.deleteByKeyHash(keyHash);
  }

  const { statusCode, body } = await run();
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

  try {
    await adapter.insert({
      keyHash,
      userId,
      operation,
      requestHash,
      statusCode,
      responseBody: typeof body === "string" ? body : JSON.stringify(body),
      expiresAt,
    });
  } catch (error) {
    if (error instanceof UniqueViolationError) {
      // Concurrent same-key request won the insert — re-read their stored reply.
      const winner = await adapter.findByKeyHash(keyHash);
      if (!winner) {
        throw new Error("Idempotency record lost during concurrent insert", { cause: error });
      }
      if (winner.requestHash !== requestHash) {
        throw new Conflict("Idempotency-Key was already used with a different request payload");
      }
      return {
        outcome: "replayed",
        statusCode: winner.statusCode ?? 0,
        body: winner.responseBody != null ? JSON.parse(winner.responseBody) : null,
      };
    }
    throw error;
  }

  return { outcome: "executed", statusCode, body };
}
