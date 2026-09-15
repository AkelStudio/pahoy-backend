# ADR 0003 — Optimistic concurrency control via ETag / If-Match

## Status

Accepted.

## Context

Multiple clients can edit the same aggregate (profile, gig, contract, review)
concurrently. A naive `UPDATE` silently overwrites the other writer (lost
update). The legacy API had no concurrency control.

## Decision

- Every mutable aggregate carries `version Int @default(1)`
  (`Profile`, `Skill`, `Gig`, `Contract`, `ContractCrossReview`, `User`
  location).
- Reads return the version in the body **and** as an `ETag: v<version>` header.
- Writes require `If-Match: <version>` (accepts `7`, `v7`, or the quoted ETag):
  - missing/empty → **428** `PRECONDITION_REQUIRED`
  - malformed → **400** `BAD_REQUEST`
  - stale → **412** `PRECONDITION_FAILED` with `currentVersion` in the envelope
- The write is a single atomic conditional statement:
  `updateMany({ where: { id, version }, data: { …, version: { increment: 1 } } })`.
  Zero affected rows ⇒ 412 (or 404 if the row is gone).
- Contract `accept` adds a **state predicate** (`status: 'Proposal',
clientId: null`) on top of the version so exactly one client can claim it.

## Consequences

- Clients must send the version they last read and surface a "changed on another
  device — refresh" affordance on 412.
- No locks or transactions are needed for the common case: the DB `WHERE` clause
  is the serialization point.
