import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "@pahoy/config";
import { prisma } from "@pahoy/db";
import { Unauthorized, RateLimited } from "@pahoy/shared";
import speakeasy from "speakeasy";
import {
  signAccessToken,
  verifyAccessToken,
  hashRefreshToken,
  ttlToMs,
  type AccessTokenPayload,
} from "./jwt.js";

const secretKey = Buffer.from(config.TOTP_ENCRYPTION_KEY.slice(0, 32), "utf8"); // AES-256 key
const encoder = new TextEncoder();

/** Encrypt a TOTP secret at rest (AES-256-GCM). */
function encryptSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretKey, iv);
  const ct = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString("base64");
}

/** Decrypt a TOTP secret stored via encryptSecret. */
function decryptSecret(encrypted: string): string {
  const raw = Buffer.from(encrypted, "base64");
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ct = raw.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", secretKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

/** Generate a base32 secret + otpauth URL (RFC 6238). */
function generateSecret(): { base32: string; otpauthUrl: string } {
  const secret = speakeasy.generateSecret({ name: config.TOTP_ISSUER });
  // speakeasy base32 already; build issuer:account URL.
  return {
    base32: secret.base32,
    otpauthUrl: `otpauth://totp/${config.TOTP_ISSUER}:${secret.base32}?secret=${secret.base32}&issuer=${config.TOTP_ISSUER}`,
  };
}

function isValidCode(secret: string, code: string): boolean {
  return speakeasy.totp.verify({ secret, encoding: "base32", token: code, window: 1 });
}

function generateRecoveryCodes(count = 8): string[] {
  return Array.from({ length: count }, () =>
    randomBytes(6)
      .toString("hex")
      .toUpperCase()
      .match(/.{1,4}/g)!
      .join("-"),
  );
}

function hashRecoveryCode(code: string): string {
  return hashRefreshToken(code); // sha256 hex
}

function codesEqual(a: string, b: string): boolean {
  const ab = encoder.encode(a);
  const bb = encoder.encode(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** Total lockout failures before backoff (OQ-1 threshold). */
const MAX_FAILED_ATTEMPTS = 6;

/**
 * Setup (F-TOTP-1): generate secret, store ENCRYPTED, confirmed=false.
 * Returns the plaintext secret + otpauthUrl (shown once).
 */
export async function totpSetup(userId: string): Promise<{ secret: string; otpauthUrl: string }> {
  const { base32, otpauthUrl } = generateSecret();
  await prisma.totpCredential.upsert({
    where: { userId },
    update: {
      secretEncrypted: encryptSecret(base32),
      confirmed: false,
      failedAttempts: 0,
      lockedUntil: null,
    },
    create: { userId, secretEncrypted: encryptSecret(base32), confirmed: false },
  });
  return { secret: base32, otpauthUrl };
}

/**
 * Confirm (F-TOTP-2): validate one code, activate, generate 8 recovery codes.
 */
export async function totpConfirm(userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
  const cred = await prisma.totpCredential.findUnique({ where: { userId } });
  if (!cred) throw new Unauthorized("TOTP not set up");

  const secret = decryptSecret(cred.secretEncrypted);
  if (!isValidCode(secret, code)) {
    throw new Unauthorized("Invalid TOTP code");
  }

  await prisma.totpCredential.update({
    where: { userId },
    data: { confirmed: true, failedAttempts: 0, lockedUntil: null },
  });

  const codes = generateRecoveryCodes();
  await prisma.recoveryCode.createMany({
    data: codes.map((c) => ({ userId, codeHash: hashRecoveryCode(c) })),
  });
  return { recoveryCodes: codes };
}

/**
 * Verify the 2FA step (F-TOTP-3): validate a single-use tempToken, then a TOTP
 * code OR a recovery code; on success issue token pair.
 */
export async function totpVerify(
  tempToken: string,
  code?: string,
  recoveryCode?: string,
): Promise<{ accessToken: string; refreshToken: string; user: unknown }> {
  const payload = verifyAccessToken(tempToken) as AccessTokenPayload | null;
  if (!payload || payload.typ !== "temp") throw new Unauthorized("Invalid or expired 2FA token");

  const cred = await prisma.totpCredential.findUnique({ where: { userId: payload.sub } });
  if (!cred || !cred.confirmed) throw new Unauthorized("2FA not enabled");

  // Anti-bruteforce (F-TOTP-6): reject when locked out.
  if (cred.lockedUntil && cred.lockedUntil > new Date()) {
    throw new RateLimited("Too many failed attempts");
  }

  const secret = decryptSecret(cred.secretEncrypted);
  let ok = false;
  if (code) {
    ok = isValidCode(secret, code);
  } else if (recoveryCode) {
    // Validate a recovery code (case-insensitive) + mark it used.
    const codes = await prisma.recoveryCode.findMany({ where: { userId: payload.sub, usedAt: null } });
    const hit = codes.find((r) => codesEqual(r.codeHash, hashRecoveryCode(recoveryCode.toUpperCase())));
    if (hit) {
      await prisma.recoveryCode.update({ where: { id: hit.id }, data: { usedAt: new Date() } });
      ok = true;
    }
  }

  if (!ok) {
    const attempts = cred.failedAttempts + 1;
    const lockedUntil = attempts >= MAX_FAILED_ATTEMPTS ? new Date(Date.now() + 60_000) : null;
    await prisma.totpCredential.update({
      where: { userId: payload.sub },
      data: { failedAttempts: attempts, lockedUntil },
    });
    if (lockedUntil) throw new RateLimited("Too many failed attempts — account locked for 1 minute");
    throw new Unauthorized("Invalid 2FA code");
  }

  // Success: reset counter, issue tokens (design §5.2 step 4).
  await prisma.totpCredential.update({
    where: { userId: payload.sub },
    data: { failedAttempts: 0, lockedUntil: null },
  });
  const user = await prisma.user.findUnique({ where: { id: payload.sub } });
  if (!user) throw new Unauthorized("Account not found");

  // Persist the refresh token (hashed, same family mechanics as login).
  const rawRefresh = randomBytes(48).toString("base64url");
  const refreshHash = hashRefreshToken(rawRefresh);
  await prisma.refreshToken.create({
    data: {
      tokenHash: refreshHash,
      userId: user.id,
      familyId: randomBytes(16).toString("hex"),
      expiresAt: new Date(Date.now() + ttlToMs(config.JWT_REFRESH_TTL)),
    },
  });
  return {
    accessToken: signAccessToken(user.id, user.username),
    refreshToken: rawRefresh,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      isStaff: user.isStaff,
      isActive: user.isActive,
      location: null,
      createdAt: user.createdAt.toISOString(),
      version: user.version,
    },
  };
}

/**
 * Disable (F-TOTP-4): verify password + a valid code (or already-live secret),
 * then delete credential + recovery codes.
 */
export async function totpDisable(userId: string, password: string, code: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new Unauthorized("Account not found");
  const { verify } = await import("argon2");
  let ok = false;
  try {
    ok = await verify(user.passwordHash, password);
  } catch {
    ok = false;
  }
  if (!ok) throw new Unauthorized("Invalid password");

  const cred = await prisma.totpCredential.findUnique({ where: { userId } });
  if (!cred || !cred.confirmed) throw new Unauthorized("2FA not enabled");
  const secret = decryptSecret(cred.secretEncrypted);
  if (!isValidCode(secret, code)) throw new Unauthorized("Invalid TOTP code");

  await prisma.$transaction([
    prisma.totpCredential.delete({ where: { userId } }),
    prisma.recoveryCode.deleteMany({ where: { userId } }),
  ]);
}

/**
 * Recovery (F-TOTP-5): verify password, invalidate old codes, issue a new set.
 */
export async function totpRecovery(userId: string, password: string): Promise<{ recoveryCodes: string[] }> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new Unauthorized("Account not found");
  const { verify } = await import("argon2");
  let ok = false;
  try {
    ok = await verify(user.passwordHash, password);
  } catch {
    ok = false;
  }
  if (!ok) throw new Unauthorized("Invalid password");

  const codes = generateRecoveryCodes();
  await prisma.$transaction([
    prisma.recoveryCode.deleteMany({ where: { userId } }),
    prisma.recoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: hashRecoveryCode(c) })) }),
  ]);
  return { recoveryCodes: codes };
}
