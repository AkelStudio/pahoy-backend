import { randomUUID } from "node:crypto";
import { hash, verify } from "argon2";
import { config } from "@pahoy/config";
import { prisma } from "@pahoy/db";
import { Unauthorized, Conflict } from "@pahoy/shared";
import type { RegisterRequest, LoginRequest } from "@pahoy/shared/schemas";
import { hashRefreshToken, issueTokenPair, signAccessToken, ttlToMs } from "./jwt.js";
import { readUserLocation } from "./user-location.js";
import type { UserResponse } from "./user-response.js";

export interface TokenPairAndUser {
  accessToken: string;
  refreshToken: string;
  user: UserResponse;
}

export type LoginResult = TokenPairAndUser | { requires2fa: true; tempToken: string };
export type { UserResponse } from "./user-response.js";

/**
 * Register flow (design §5.1): hash password (argon2id), then in ONE
 * transaction create User + Profile + ClientProfile + TalentProfile. Any
 * failure rolls back — no orphan profiles. P2002 (username/email unique) → 409.
 */
export async function register(input: RegisterRequest): Promise<TokenPairAndUser> {
  const passwordHash = await hash(input.password);

  let created:
    | {
        id: string;
        username: string;
        email: string;
        isStaff: boolean;
        isActive: boolean;
        createdAt: Date;
        version: number;
      }
    | undefined;

  try {
    created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { username: input.username, email: input.email, passwordHash },
      });
      const profile = await tx.profile.create({ data: { userId: user.id } });
      await tx.clientProfile.create({ data: { profileId: profile.id } });
      await tx.talentProfile.create({ data: { profileId: profile.id } });
      return user;
    });
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "P2002") {
      throw new Conflict("A user with that username or email already exists");
    }
    throw err;
  }

  const tokens = issueTokenPair(created.id, created.username);
  await prisma.refreshToken.create({
    data: {
      tokenHash: hashRefreshToken(tokens.refreshToken),
      userId: created.id,
      familyId: randomUUID(),
      expiresAt: new Date(Date.now() + ttlToMs(config.JWT_REFRESH_TTL)),
    },
  });

  return { ...tokens, user: await toUserResponse(created) };
}

/**
 * Login (design §5.2, no-2FA path). Wrong creds OR inactive account → 401.
 * TOTP enabled (confirmed) → 2FA interrupt (full flow in T12).
 */
export async function login(input: LoginRequest): Promise<LoginResult> {
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  if (!user) throw new Unauthorized("Invalid email or password");

  try {
    const ok = await verify(user.passwordHash, input.password);
    if (!ok) throw new Unauthorized("Invalid email or password");
  } catch (err) {
    if (err instanceof Unauthorized) throw err;
    // Malformed stored hash (e.g. the anonymous seed user) is still invalid.
    throw new Unauthorized("Invalid email or password");
  }
  if (!user.isActive) throw new Unauthorized("Account is disabled");

  const totp = await prisma.totpCredential.findUnique({ where: { userId: user.id } });
  if (totp && totp.confirmed) {
    // 2FA interrupt (design §5.2 step 3): single-use temp ~5m token.
    return { requires2fa: true, tempToken: signAccessToken(user.id, user.username, "temp") };
  }

  const tokens = issueTokenPair(user.id, user.username);
  await prisma.refreshToken.create({
    data: {
      tokenHash: hashRefreshToken(tokens.refreshToken),
      userId: user.id,
      familyId: randomUUID(),
      expiresAt: new Date(Date.now() + ttlToMs(config.JWT_REFRESH_TTL)),
    },
  });

  return { ...tokens, user: await toUserResponse(user) };
}

/** Current authenticated user (GET /v1/auth/user). */
export async function getUser(userId: string): Promise<UserResponse> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new Unauthorized("Account not found");
  return await toUserResponse(user);
}

/**
 * Serialize a User row to the public response (never passwordHash; withhold
 * isAnonymous). Reads the stored PostGIS location as `[longitude, latitude]`.
 */
export async function toUserResponse(user: {
  id: string;
  username: string;
  email: string;
  isStaff: boolean;
  isActive: boolean;
  createdAt: Date;
  version: number;
}): Promise<UserResponse> {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    location: await readUserLocation(user.id),
    isStaff: user.isStaff,
    isActive: user.isActive,
    createdAt: user.createdAt.toISOString(),
    version: user.version,
  };
}
