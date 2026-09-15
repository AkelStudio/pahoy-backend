# ADR 0001 — Modular monolith API + separate Socket.IO gateway

## Status

Accepted.

## Context

The legacy backend was a Django/DRF project. The rewrite must serve both a REST
API (`/v1`) and a realtime Socket.IO surface, and must scale the realtime tier
independently without sacrificing a simple local/dev story.

## Decision

- `apps/api` is a single Express **modular monolith**: one process, feature
  modules (`auth`, `media`, `profile`, `skills`, `gigs`, `contracts`, `reviews`,
  `talents`, `chat`), shared conventions middleware, and a central error handler.
- Realtime lives in a **separate deployable**, `apps/gateway` (Socket.IO).
- Cross-cutting logic is shared through workspace packages:
  `@pahoy/config` (env), `@pahoy/db` (Prisma + stores), `@pahoy/shared` (errors,
  pagination, OCC, idempotency, schemas, chat core).
- The gateway is stateless apart from Redis; replicas share rooms via the
  `@socket.io/redis-adapter`.

## Consequences

- Features stay in one codebase (no premature microservices), but the realtime
  tier can be replicated/scaled on its own.
- The gateway duplicates nothing important: message validation is the shared
  `sendChatMessage` core with a Prisma-backed `ChatStore`, so REST and sockets
  cannot drift.
- One PostgreSQL and one Redis are the only stateful dependencies.
