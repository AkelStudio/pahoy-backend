import { hash, verify } from "argon2";
import { prisma } from "@pahoy/db";
import {
  Unauthorized,
  Conflict,
  PreconditionFailed,
  NotFound,
} from "@pahoy/shared";
import type {
  ChangeEmailRequest,
  ChangePasswordRequest,
  DeleteAccountRequest,
  UpdateLocationRequest,
} from "@pahoy/shared/schemas";
import { toUserResponse, type UserResponse } from "./service.js";

export const ANONYMOUS_USER_ID = "00000000-0000-4000-8000-000000000001";

/**
 * Change email (F-AUTH-7): verify password, then update email (citext unique).
 * OQ-3: no verification email is sent yet — flagged per requirement A2.
 */
export async function changeEmail(userId: string, input: ChangeEmailRequest): Promise<UserResponse> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new Unauthorized("Account not found");
  await verifyPasswordOr401(user.passwordHash, input.password);

  try {
    const updated = await prisma.user.update({
      where: { id: userId },
      data: { email: input.newEmail },
    });
    return toUserResponse(updated);
  } catch (err) {
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: string }).code === "P2002"
    ) {
      throw new Conflict("That email is already in use");
    }
    throw err;
  }
}

/**
 * Change password (F-AUTH-8): verify current, update hash (argon2id), then
 * revoke ALL refresh tokens for the user (revoke every session).
 */
export async function changePassword(userId: string, input: ChangePasswordRequest): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new Unauthorized("Account not found");
  await verifyPasswordOr401(user.passwordHash, input.currentPassword);

  const newHash = await hash(input.newPassword);

  // Revoke all refresh tokens (every session) — tag families so any new token
  // can't reuse an old family.
  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { passwordHash: newHash },
    }),
    prisma.refreshToken.updateMany({
      where: { userId },
      data: { revokedAt: new Date(), familyRevoked: true },
    }),
  ]);
}

/**
 * Delete account (F-AUTH-9, design §5.7): verify password, then anonymize in a
 * transaction: mark anonymous, null PII, invalidate password, reassign
 * Message.senderId → ANONYMOUS_USER_ID, Contract.clientId → null, retain
 * Profile. 204 (no body). Never hard-deletes users with history.
 */
export async function deleteAccount(userId: string, input: DeleteAccountRequest): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new Unauthorized("Account not found");
  await verifyPasswordOr401(user.passwordHash, input.password);

  await prisma.$transaction(async (tx) => {
    // Reassign messages that referenced this user to the anonymous replacement.
    await tx.message.updateMany({
      where: { senderId: userId },
      data: { senderId: ANONYMOUS_USER_ID },
    });
    // Contracts where this user was the client → null the client (design §2.4).
    await tx.contract.updateMany({
      where: { clientId: userId },
      data: { clientId: null },
    });
    // Anonymize the user row (retain Profile, keep location but excluded).
    await tx.user.update({
      where: { id: userId },
      data: {
        isAnonymous: true,
        isActive: false,
        email: `deleted+${userId}@anon.local`,
        username: `deleted-${userId}`,
        passwordHash: "!", // invalidated, unusable
      },
    });
  });
}

/**
 * Update location (F-AUTH-10, design §4.6): OCC-guarded. `location` is a
 * PostGIS `geometry(Point,4326)` column — written via raw SQL with an atomic
 * `WHERE id AND version` guard; bumps `version`.
 */
export async function updateLocation(
  userId: string,
  version: number,
  input: UpdateLocationRequest,
): Promise<UserResponse> {
  const result = await prisma.$executeRaw`
    UPDATE "User"
    SET "location" = ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326),
        "version" = "version" + 1,
        "updatedAt" = NOW()
    WHERE "id" = ${userId} AND "version" = ${version}
  `;

  if (result === 0) {
    const current = await prisma.user.findUnique({ where: { id: userId } });
    if (!current) throw new NotFound("Account not found");
    throw new PreconditionFailed(current.version);
  }

  const updated = await prisma.user.findUnique({ where: { id: userId } });
  if (!updated) throw new NotFound("Account not found");
  return toUserResponse(updated);
}

/** Verify a plaintext password against an argon2 hash, else 401. */
async function verifyPasswordOr401(hashStr: string, plaintext: string): Promise<void> {
  let ok = false;
  try {
    ok = await verify(hashStr, plaintext);
  } catch {
    ok = false; // malformed stored hash → invalid
  }
  if (!ok) throw new Unauthorized("Invalid password");
}