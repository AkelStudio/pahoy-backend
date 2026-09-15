import { Conflict, NotFound } from "./index.js";

/**
 * Map a Prisma error to an AppError per design §7 / §4.2 — without importing
 * the generated Prisma client (packages/shared has no dependency on the
 * runtime client; we duck-type the error's `code` property).
 * - P2002 (unique constraint) → 409 Conflict
 * - P2025 (record not found / FK target missing) → 404 NotFound (default)
 *   or 409 Conflict via the `context` override.
 */

interface PrismaKnownError {
  code?: string;
}

export function mapPrismaError(
  error: unknown,
  context?: { p2025?: "notFound" | "conflict"; message?: string },
): Error {
  if (typeof error === "object" && error !== null) {
    const code = (error as PrismaKnownError).code;
    if (code === "P2002") {
      return new Conflict(context?.message ?? "A record with the same unique value already exists");
    }
    if (code === "P2025") {
      const asConflict = context?.p2025 === "conflict";
      return asConflict
        ? new Conflict(context?.message ?? "A required related record does not exist")
        : new NotFound(context?.message ?? "Record not found");
    }
  }
  return error instanceof Error ? error : new Error(String(error));
}
