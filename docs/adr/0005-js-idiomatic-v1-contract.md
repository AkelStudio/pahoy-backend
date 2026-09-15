# ADR 0005 — JS-idiomatic `/v1` contract (DRF compatibility dropped)

## Status

Accepted.

## Context

The legacy API exposed `/api/...` paths with DRF conventions: trailing slashes,
`snake_case` fields, `Authorization: Token …`, DRF pagination
(`{count, next, previous, results}`), and `{detail}` errors. The new backend is
JavaScript/TypeScript end to end; emulating DRF would add a translation layer
with no benefit.

## Decision

Drop DRF compatibility and adopt a JS-idiomatic contract:

- Path prefix `/v1`, **no trailing slashes**, camelCase path segments
  (`/v1/skills/retrieve/:skillId`).
- **camelCase** JSON everywhere (Prisma-native); no snake_case serializer.
- `Authorization: Bearer <accessToken>`.
- Collections use a `{ data, meta }` envelope: `meta = { page, pageSize, total,
totalPages }` for lists, `meta = { nextCursor }` for chat messages (`afterId`).
- Errors use `{ error: { code, message, details?, currentVersion?, requestId? } }`.
- All enum values and schema names are **English**
  (`ContractStatus { Proposal, Active, Concluded, Confirmed, Dispute, Canceled }`,
  `PriceType { Fixed, Hourly }`).
- Legacy token endpoints (`/api/auth/token/obtain|refresh|logout`) are removed in
  favour of `/v1/auth/login|refresh|logout`.

## Consequences

- The front-end must be migrated (see `docs/frontend-integration.md`); this is a
  deliberate, documented break with the legacy client.
- Money crosses the wire as a **string** (see ADR 0006).
