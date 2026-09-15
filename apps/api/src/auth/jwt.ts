import { createHash, randomBytes } from "node:crypto";
import jsonwebtoken, { type SignOptions } from "jsonwebtoken";
import { config } from "@pahoy/config";

const { sign, verify } = jsonwebtoken;

export interface AccessTokenPayload {
  sub: string; // user id
  username: string;
  /** JWT type discriminator: "access" | "temp". */
  typ: "access" | "temp";
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

/** Hex sha-256 (used to store refresh tokens hashed at rest, §F-AUTH-3). */
export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Generate an opaque unguessable refresh token (random 48 bytes). */
export function generateRefreshToken(): string {
  return randomBytes(48).toString("base64url");
}

/**
 * Sign an access token (design §5.1/5.2): sub=userId, ~15m TTL.
 * `typ` distinguishes access from the short-lived temp (TOTP) token.
 */
export function signAccessToken(userId: string, username: string, typ: "access" | "temp" = "access"): string {
  if (typ === "temp") {
    // Single-use temp token for the 2FA step (design §5.2 step 3, ~5m).
    return sign({ sub: userId, username, typ }, config.JWT_SECRET, {
      expiresIn: 300 as SignOptions["expiresIn"],
      issuer: "pahoy-api",
    });
  }
  return sign({ sub: userId, username, typ }, config.JWT_SECRET, {
    expiresIn: config.JWT_ACCESS_TTL as SignOptions["expiresIn"],
    issuer: "pahoy-api",
  });
}

/**
 * Verify an access token; returns the payload or null when invalid/expired.
 * Used by auth middleware + TOTP verify.
 */
export function verifyAccessToken(token: string): AccessTokenPayload | null {
  try {
    const decoded = verify(token, config.JWT_SECRET, { issuer: "pahoy-api" });
    if (typeof decoded === "string" || !decoded.sub || !decoded.typ) return null;
    return {
      sub: String(decoded.sub),
      username: String(decoded.username ?? ""),
      typ: decoded.typ,
    };
  } catch {
    return null;
  }
}

/**
 * Issue an access token + a new raw refresh token.
 *
 * SECURITY: this returns ONLY the client-facing fields. Callers persist the
 * refresh token via `hashRefreshToken(tokens.refreshToken)`; the hash is
 * deliberately NOT part of this object so it can never leak when a response is
 * built by spreading the pair (see ADR 0010 / regression tests in
 * `auth/response-shape.integration.test.ts`).
 */
export function issueTokenPair(userId: string, username: string): TokenPair {
  return {
    accessToken: signAccessToken(userId, username),
    refreshToken: generateRefreshToken(),
  };
}

/** Compute the persisted refresh hash for a presented raw refresh token. */
export function hashRefreshToken(rawRefresh: string): string {
  return sha256Hex(rawRefresh);
}

/** Duration string mapped to ms for TTL checks (e.g. refresh expiry). */
export function ttlToMs(ttl: string): number {
  const m = /^(\d+)([smhd])$/.exec(ttl);
  if (!m) throw new Error(`invalid TTL: ${ttl}`);
  const n = Number(m[1]);
  const unit = m[2] as "s" | "m" | "h" | "d";
  const mult = { s: 1, m: 60, h: 3600, d: 86400 }[unit];
  return n * mult * 1000;
}
