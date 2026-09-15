# PaHoy Backend — Project Context & Current State

Auto-loaded context for every session. Keep this file concise and current when state changes.

## What this project is

Greenfield rewrite of the PaHoy freelancing marketplace backend from Django/DRF to **Node.js 24 + TypeScript** (Express modular monolith + Socket.IO gateway), PostgreSQL/PostGIS via **Prisma ORM 7**, Redis, JWT + TOTP 2FA, presigned-S3 uploads, Docker. Follows **Spec-Driven Development (SDD)**.

## Current state (as of last session)

- **Spec phase COMPLETE and APPROVED.** Implementation has NOT started.
- Approved specs: `.kilo/specs/pahoy-refactor/{requirements,design,tasks}.md`
  - `requirements.md` — behavior/contract, OCC, idempotency, JS-idiomatic conventions.
  - `design.md` — architecture, Prisma 7 data model, `/v1` API contract, flows, test strategy.
  - `tasks.md` — 27 ordered tasks (T01–T27); **next step is T01** (monorepo init).
- Agent rules file: `.kilo/agent/spec-executor.md` — tasks one-at-a-time, review/approval after each task, commit-message proposal then approval, commit only after message approval.
- Decision record: `.kilo/pahoy-refactor-plan.md` (moved here from repo root).
- `README.md` — rewritten as the entry doc (current state + links to specs).
- Legacy contract `api-spec.json` — **IGNORED / non-authoritative** for now; kept in repo only for potential context later.
- `README-UPDATE.md` — **deleted** (superseded by `design.md`).
- Project dir is **NOT yet a git repo** (T01 will `git init`).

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
- **Migrations:** do NOT create/generate migrations during intermediate tasks. `schema.prisma` evolves freely as tasks land; ALL migrations (a single comprehensive set) are generated only at the **last task (T27)**. Dev DB schema changes made mid-implementation may be applied directly for local testing but must never be shipped as migration files until T27.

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
