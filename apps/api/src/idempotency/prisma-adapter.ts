import { prisma } from "@pahoy/db";
import { UniqueViolationError, type IdempotencyAdapter, type IdempotencyRecord } from "@pahoy/shared/idempotency";

/**
 * Prisma-backed idempotency store (design §4.4). Maps the `IdempotencyKey`
 * table to the shared `IdempotencyAdapter`; a P2002 on insert becomes
 * `UniqueViolationError` so the service can fall back to the stored reply.
 */
export const prismaIdempotencyAdapter: IdempotencyAdapter = {
  async findByKeyHash(keyHash: string): Promise<IdempotencyRecord | null> {
    const row = await prisma.idempotencyKey.findUnique({ where: { keyHash } });
    return row ?? null;
  },

  async insert(data): Promise<void> {
    try {
      await prisma.idempotencyKey.create({
        data: {
          keyHash: data.keyHash,
          userId: data.userId,
          operation: data.operation,
          requestHash: data.requestHash,
          statusCode: data.statusCode,
          responseBody: data.responseBody,
          expiresAt: data.expiresAt,
        },
      });
    } catch (err) {
      if (
        err &&
        typeof err === "object" &&
        "code" in err &&
        (err as { code?: string }).code === "P2002"
      ) {
        throw new UniqueViolationError();
      }
      throw err;
    }
  },

  async deleteByKeyHash(keyHash: string): Promise<void> {
    await prisma.idempotencyKey.deleteMany({ where: { keyHash } });
  },
};