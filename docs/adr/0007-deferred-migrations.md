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

- `prisma/migrations/` holds a **single comprehensive `init`** migration (see the
  outcome below); the interim state during implementation had only the initial one.
- At T27, generate the migration set and re-run the full suite against a fresh DB.

## Outcome (T27)

Executed as planned: the intermediate migration was replaced by one clean `init`
migration spanning the whole schema, with the two SQL bits Prisma cannot express
re-added by hand (`CREATE EXTENSION postgis` / `citext` at the top;
`uq_user_email_lower` expression index at the end). Applied to a fresh database,
seeded, and the full suite passes; the CI drift gate
(`prisma migrate diff --from-config-datasource --to-schema`) reports **no
difference**, and the from-scratch `docker compose up` smoke passes.

## Amendment (2026-09-17) — local-dev stage: no migrations

The platform is not production-ready and holds only local development data, so
migration files are **not** created at this stage. `schema.prisma` evolves and is
applied directly with `prisma db push`; existing local data may be reset.

Consequences:

- CI applies the schema with `prisma db push`, after bootstrapping the raw SQL it
  cannot express: `CREATE EXTENSION postgis` / `citext` and the
  `uq_user_email_lower` expression unique index.
- The `prisma migrate diff` drift gate is **removed** until migrations resume.
- `packages/db` gains a `db:push` script. `db:generate` is still required after a
  schema change: this repo generates the client to a custom output path and
  `db push` does **not** regenerate it.
- The single `init` migration stays in the tree for history only; CI no longer
  applies it.
