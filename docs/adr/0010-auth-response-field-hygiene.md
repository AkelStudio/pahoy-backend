# ADR 0010 — Auth responses expose only client-facing token fields

## Status

Accepted.

## Context

`issueTokenPair()` originally returned the refresh hash (and a duplicate of the
raw refresh token) alongside the client-facing pair:

```ts
{
  (accessToken, refreshToken, rawRefresh, refreshHash);
}
```

Call sites built responses by spreading the pair — `return { ...tokens, user }` —
so `POST /v1/auth/register`, `POST /v1/auth/login` (non-2FA) and
`POST /v1/auth/refresh` leaked internal fields:

- `refreshHash` — the value stored in `RefreshToken.tokenHash` (server-side state)
- `rawRefresh` — a redundant duplicate of `refreshToken`

The front-end ignores unknown fields, so this was a **server-side** leak rather
than a functional break, but it exposed internal storage details to every client.

## Decision

- `issueTokenPair()` returns **only** `{ accessToken, refreshToken }`. The
  refresh hash is deliberately **not** part of the object, so spreading the pair
  into a response cannot leak internals.
- Call sites that persist the session compute the hash explicitly:
  `tokenHash: hashRefreshToken(tokens.refreshToken)`.
- The 2FA verify path already constructed its response field-by-field and was
  unaffected; it is now covered by the same tests.
- Auth responses are locked by `auth/response-shape.integration.test.ts`, which
  asserts the **exact** top-level keys for register, login, refresh and
  `totp/verify`, plus the `user` shape, and forbids `rawRefresh`/`refreshHash`/
  `tokenHash`/`passwordHash`/`isAnonymous`/`secretEncrypted` anywhere in the body.

## Consequences

- No auth endpoint returns refresh hashes or duplicate secrets.
- The structural change (hash removed from the returned object) makes the leak
  hard to reintroduce; the exact-key test makes it loud if it ever is.
