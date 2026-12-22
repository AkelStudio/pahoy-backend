# PaHoy Backend — Project Context & Current State

Auto-loaded context for every session. Keep this file concise and current when state changes.

## What this project is

Greenfield rewrite of the PaHoy freelancing marketplace backend from Django/DRF to **Node.js 24 + TypeScript** (Express modular monolith + Socket.IO gateway), PostgreSQL/PostGIS via **Prisma ORM 7**, Redis, JWT + TOTP 2FA, presigned-S3 uploads, Docker. Follows **Spec-Driven Development (SDD)**.

## Current state (as of 2026-12-22)

- **Implementation COMPLETE (T01–T27)** and pushed to `origin/main` (`a4496a9`,
  2026-09-18); deployed to the `development` AWS environment. This file was
  refreshed 2026-12-22 (it previously described the pre-implementation state).
- Specs: `.kilo/specs/pahoy-refactor/{requirements,design,tasks}.md` (historical
  record of the approved rewrite); agent rules in `.kilo/agent/spec-executor.md`.
- Contract authority: `docs/openapi.json` (generated from Zod; regenerate with
  `pnpm openapi`), `docs/frontend-integration.md`, ADRs 0001–0011 in `docs/adr/`.
  The legacy `api-spec.json` in the repo root is **non-authoritative**.
- Cross-repo status and runbook: `../PaHoy/docs/migration-status.md`. Local
  project memory (all 7 repos): `../MEMORY.md`.
- Known debt: HTTP rate-limit is configured (`packages/config`) but not wired as
  middleware; schema is applied with `prisma db push` (no migrations, ADR 0007
  amended) until leaving local-dev.

## Key approved decisions (do not silently change)

- **DRF compatibility dropped.** JS-idiomatic contract: `/v1` prefix, camelCase JSON, no trailing slashes, `Bearer` JWT.
- **OCC:** integer `version` + `ETag` on reads, `If-Match` on writes → missing 428, mismatch 412, across all mutable aggregates (Profile, Skill, Gig, Contract incl. `accept`, Review, User location).
- **Idempotency:** `Idempotency-Key` header (contract create/accept, chat room create/message send) + `messageId` dedupe on Socket.IO.
- **Prisma ORM 7:** `prisma-client` generator (output required), `prisma.config.ts`, `@prisma/adapter-pg` driver adapter, ESM.
- **Auth:** access ~15m + rotating refresh ~7d (hashed in Postgres, family revoke with reuse-grace window), optional TOTP with per-account anti-bruteforce.
- **Contracts:** status machine `Proposal → Active → Concluded` (+ Confirmed/Dispute/Canceled); `accept` guarded by version + state predicate (exactly-once).
- **Money:** `Decimal(12,2)`, serialized as string.
- **Language of schema/naming:** all enum values and schema properties (model + field names) are **English** — `ContractStatus { Proposal, Active, Concluded, Confirmed, Dispute, Canceled }`, `PriceType { Fixed, Hourly }`.
- **Collections:** `{ data, meta }` envelope; page-number for lists, `afterId` cursor for chat messages.
- **Health:** `/v1/health/live` + `/v1/health/ready`.
- Fixed legacy typo: `gig_secong_img` → `gigSecondImg`.
- **Migrations:** schema is applied with **`prisma db push`** while the platform is
  local-dev only (ADR 0007 as amended 2026-09-17); do NOT run `prisma migrate`.
  The single `init` migration under `packages/db/prisma/migrations/` is history only.
  Note: `db push` does not regenerate the Prisma client here — run `db:generate` too.

## Open questions to close during implementation

- OQ-1 JWT lifetimes / rate-limit thresholds; OQ-2 `tags` jsonb vs string; OQ-3 change-email re-verification; OQ-4 chat pagination (cursor confirmed by plan) — each resolved at its task (see `tasks.md`).

## Agent workflow rules (per spec-executor.md)

1. Execute tasks from `tasks.md` one at a time, verifying each (tests/typecheck/lint).
2. Required **review & approval after each task** before the next.
3. After approval, **propose a commit message** (Angular Conventional Commits).
4. **Commit only after the commit message is approved.**

## Conventions

- Angular Conventional Commits; never commit secrets/`.env`.
- Follow approved specs exactly; if a spec gap appears, stop and flag it instead of improvising.
