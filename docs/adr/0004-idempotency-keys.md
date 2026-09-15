# ADR 0004 — Idempotency keys for mutating requests

## Status

Accepted.

## Context

Mobile/offline clients retry on timeouts. Without protection, a retried
"create contract" or "send message" duplicates work.

## Decision

- Mutating endpoints accept an **`Idempotency-Key`** header:
  `POST /v1/contracts/create`, `PATCH /v1/contracts/accept/:id`,
  `POST /v1/chat/rooms/create`, `POST /v1/chat/rooms/:id/messages`.
- Keys are stored in `IdempotencyKey` as
  `keyHash = sha256(<userId>\0<operation>\0<key>)` (scoped per user + operation)
  with a `requestHash` and a TTL (~24 h).
- Behaviour: identical key + identical payload ⇒ **replay** the stored response;
  identical key + **different** payload ⇒ **409** `CONFLICT`.
- Concurrency is resolved by the unique `keyHash`: the loser of the insert race
  re-reads and replays the winner's reply.
- Expired rows are removed lazily on access.
- Chat messages additionally dedupe on the client-supplied **`messageId`**
  (unique), so socket and REST sends can be retried safely.

## Consequences

- Clients should generate a fresh key per logical operation (a UUID), reuse it
  only for retries, and treat 409 as "you sent different data with the same key".
