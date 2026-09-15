# ADR 0002 — JWT access tokens + rotating refresh with reuse detection

## Status

Accepted.

## Context

The legacy API issued a single long-lived DRF `Token` (`Authorization: Token …`).
That is hard to revoke and unsafe over time. We need short-lived authorization
with revocable, rotating sessions.

## Decision

- **Access token**: JWT signed with `JWT_SECRET`, ~15 min (`JWT_ACCESS_TTL`),
  carries `sub` (user id) and `typ: "access"` (issuer `pahoy-api`).
- **Refresh token**: opaque 48-byte random string, stored **hashed** (sha-256) in
  Postgres with a `familyId` and an absolute expiry (~7 days).
- **Rotation**: `POST /v1/auth/refresh` revokes the presented token and issues a
  replacement in the same family (`replacedById`/`rotatedFromId`).
- **Reuse grace**: a token revoked _by rotation_ may be re-presented within
  `REFRESH_GRACE_SECONDS` (default 30 s) without revoking the family — this makes
  concurrent refreshes from multiple tabs idempotent.
- **Reuse detection**: presenting a rotated token _after_ the grace window revokes
  the entire family (`familyRevoked = true`) → 401.
- **Logout** revokes the presented token and is deliberately **not**
  grace-extendable (no `replacedById`).
- **2FA**: a `typ: "temp"` JWT (~5 min) is issued when TOTP is enabled; it is
  single-use for `POST /v1/auth/totp/verify` and is rejected by the API/gateway
  as an access token.

## Consequences

- Sessions are revocable server-side; a stolen refresh token is detectable via
  rotation.
- Clients must persist the newest refresh token and be prepared for a 401 (drop
  the session and re-authenticate) on family revocation.
