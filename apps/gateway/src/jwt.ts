import jsonwebtoken from "jsonwebtoken";
import { config } from "@pahoy/config";

const { verify } = jsonwebtoken;

export interface AccessTokenPayload {
  sub: string;
  username: string;
}

/**
 * Verify an access token at the socket handshake (design §6). Rejects invalid,
 * expired, or non-`access` tokens (temp 2FA tokens are not valid here).
 * Refresh happens over REST only.
 */
export function verifyAccessToken(token: string): AccessTokenPayload | null {
  try {
    const decoded = verify(token, config.JWT_SECRET, { issuer: "pahoy-api" });
    if (typeof decoded === "string" || !decoded.sub || decoded.typ !== "access") return null;
    return { sub: String(decoded.sub), username: String(decoded.username ?? "") };
  } catch {
    return null;
  }
}
