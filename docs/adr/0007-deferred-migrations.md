# ADR 0007 — Migrations are generated once, at the end of implementation

## Status
Accepted.

## Context
The rewrite adds the whole schema incrementally while features land. Generating a
migration per task would create dozens of throwaway migrations and constant
drift churn during implementation.

## Decision
- `packages/db/prisma/schema.prisma` **evolves freely** as tasks land.
- **No migration files are created during intermediate tasks.** A single
  comprehensive migration set is generated at the final infrastructure task
  (T27).
- Local development may apply schema changes directly to the dev database so
  integration tests run against the current shape; those direct changes are never
  shipped as migration files before T27.

## Consequences
- `prisma/migrations/` currently holds only the initial migration; a from-scratch
  `docker compose up` (whose `migrate` service runs `prisma migrate deploy`) is
  fully valid only **after T27**.
- At T27, generate the migration set and re-run the full suite against a fresh DB.
