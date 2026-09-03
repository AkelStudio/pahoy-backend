import {
  BadRequest,
  NotFound,
  PreconditionFailed,
  PreconditionRequired,
} from "../errors/index.js";

/**
 * OCC (optimistic concurrency control) helpers (design §4.3, F-OCC-1..3).
 * Transport-agnostic: header parsing + ETag generation are pure functions; the
 * atomic optimistic update is a factory over a minimal model-like adapter so it
 * is unit-testable without a database.
 */

export const ETAG_PREFIX = "v";

/** Build the response ETag: `"v<version>"`. */
export function setETag(version: number): string {
  return `${ETAG_PREFIX}${version}`;
}

/**
 * Parse an `If-Match` request header into its integer base version.
 * Accepts `"7"`, `"v7"`, or a full prior ETag `"v7"`.
 * - missing/empty → 428 `PreconditionRequired`
 * - malformed → 400 `BadRequest`
 * - ok → integer
 */
export function parseIfMatch(header: string | undefined): number {
  if (header === undefined || header.trim() === "") {
    throw new PreconditionRequired();
  }
  const trimmed = header.trim().replace(/^"|"$/g, "");
  const match = /^v?(\d+)$/.exec(trimmed);
  if (!match) {
    throw new BadRequest("If-Match must be an integer version (e.g. `7`) or an ETag (`v7`)");
  }
  return Number.parseInt(match[1]!, 10);
}

/** Minimal model adapter exposing the operations OCC needs. */
export interface OptimisticModel<T extends { id: string; version: number }> {
  updateMany(args: {
    where: { id: string; version: number };
    data: Partial<Omit<T, "id" | "version">> & { version: { increment: number } };
  }): Promise<{ count: number }>;
  findUnique(args: { where: { id: string } }): Promise<T | null>;
}

export type ApplyOptimisticUpdate<T extends { id: string; version: number }> = (
  id: string,
  version: number,
  changes: Partial<Omit<T, "id" | "version">>,
) => Promise<T>;

/**
 * Build an optimistic update for a model.
 *
 * Runs `updateMany({ where: { id, version }, data: { ...changes, version: { increment: 1 } } })`
 * (atomic in a single statement, F-OCC-3). On `count === 0`:
 * - row gone → 404 NotFound
 * - version mismatch → 412 PreconditionFailed with the re-read `currentVersion`
 *
 * On success, re-reads and returns the updated row (version already incremented).
 */
export function makeApplyOptimisticUpdate<T extends { id: string; version: number }>(
  model: OptimisticModel<T>,
): ApplyOptimisticUpdate<T> {
  return async (id, version, changes) => {
    const result = await model.updateMany({
      where: { id, version },
      data: { ...changes, version: { increment: 1 } },
    });

    if (result.count === 0) {
      const current = await model.findUnique({ where: { id } });
      if (!current) {
        throw new NotFound();
      }
      throw new PreconditionFailed(current.version);
    }

    const updated = await model.findUnique({ where: { id } });
    if (!updated) {
      // Deleted between the update and the read — treat as not found.
      throw new NotFound();
    }
    return updated;
  };
}