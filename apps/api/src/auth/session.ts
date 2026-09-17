import { randomUUID } from "node:crypto";
import { config } from "@pahoy/config";
import { prisma } from "@pahoy/db";
import { Unauthorized } from "@pahoy/shared";
import { issueTokenPair, hashRefreshToken } from "./jwt.js";
import { toUserResponse, type TokenPairAndUser } from "./service.js";

/**
 * Refresh-token session management (design §5.3, T10).
 *
 * - `rotateRefreshToken(raw)`:
 *   1. hash incoming refresh, lookup by tokenHash
 *   2. revokedAt set:
 *      - within REFRESH_GRACE_SECONDS of createdAt → concurrent duplicate:
 *        treat grace-window race; rotate the *replacement* idempotently
 *      - after grace → genuine reuse → revoke entire family (familyId), 401
 *   3. not revoked → mark old revokedAt=now, replacedById=newId; insert new
 *      hashed refresh (same familyId); return fresh tokens.
 * - `revokeRefreshToken(raw)` → mark revokedAt (logout, 204).
 */
export async function rotateRefreshToken(rawRefresh: string): Promise<TokenPairAndUser> {
  const tokenHash = hashRefreshToken(rawRefresh);
  const existing = await prisma.refreshToken.findUnique({ where: { tokenHash } });

  if (!existing) {
    throw new Unauthorized("Unknown or expired refresh token");
  }

  // A family-revoked member is permanently dead — no grace-window exception.
  if (existing.familyRevoked) {
    throw new Unauthorized("Refresh token reuse detected — session revoked");
  }

  // Revoked? Apply the reuse-grace window (§5.3 step 2). Only tokens revoked
  // BY ROTATION (they carry a replacedById) get the grace exception — a token
  // from an explicit logout has no replacement, so it stays dead.
  if (existing.revokedAt) {
    if (!existing.replacedById) {
      throw new Unauthorized("Refresh token revoked");
    }
    const age = Date.now() - existing.createdAt.getTime();
    const graceMs = config.REFRESH_GRACE_SECONDS * 1000;

    if (age <= graceMs) {
      // Concurrent duplicate in the grace window: the replacement should
      // already exist; rotate *that* one idempotently. If missing (data race),
      // fall through and rotate this revoked row again.
      if (existing.replacedById) {
        const replacement = await prisma.refreshToken.findUnique({ where: { id: existing.replacedById } });
        // Replacement must be live AND its family must not have been revoked.
        if (replacement && !replacement.revokedAt && !replacement.familyRevoked) {
          return rotate(existing.userId, replacement);
        }
      }
      // Still within grace: allow one more rotation off the revoked row.
      return rotate(existing.userId, existing);
    }

    // Genuine reuse after the grace window → revoke the whole family.
    await prisma.refreshToken.updateMany({
      where: { familyId: existing.familyId },
      data: { revokedAt: new Date(), familyRevoked: true },
    });
    throw new Unauthorized("Refresh token reuse detected — session revoked");
  }

  // Not revoked → normal rotation.
  return rotate(existing.userId, existing);
}

/** Core rotation: revoke the presented token, insert its replacement, return fresh tokens. */
async function rotate(
  userId: string,
  presented: { id: string; familyId: string; expiresAt: Date; familyRevoked?: boolean },
): Promise<TokenPairAndUser> {
  if (presented.familyRevoked) {
    throw new Unauthorized("Refresh token reuse detected — session revoked");
  }
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive) {
    throw new Unauthorized("Account is disabled");
  }

  const tokens = issueTokenPair(user.id, user.username);
  const newId = randomUUID();

  // Mark presented token revoked + link to its replacement.
  await prisma.refreshToken.updateMany({
    where: { id: presented.id, revokedAt: null },
    data: { revokedAt: new Date(), replacedById: newId },
  });

  await prisma.refreshToken.create({
    data: {
      id: newId,
      tokenHash: hashRefreshToken(tokens.refreshToken),
      userId,
      familyId: presented.familyId,
      expiresAt: presented.expiresAt, // same absolute expiry (no sliding)
      rotatedFromId: presented.id,
    },
  });

  return { ...tokens, user: await toUserResponse(user) };
}

/** Logout: revoke the presented refresh token (204). */
export async function revokeRefreshToken(rawRefresh: string): Promise<void> {
  const tokenHash = hashRefreshToken(rawRefresh);
  await prisma.refreshToken.updateMany({
    where: { tokenHash, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
