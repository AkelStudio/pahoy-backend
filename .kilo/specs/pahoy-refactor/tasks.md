# PaHoy Backend — Node.js Refactor — Tasks

Feature: `pahoy-refactor`
Status: Draft (Phase 3 — ready for execution)
Depends on: `requirements.md` (approved), `design.md` (approved, Prisma 7).

Each task is **atomic, testable, and commits as one unit**. Tasks must be executed in order; a task is "done" only when its Verify block passes. Remaining open questions (OQ-1..OQ-4) are resolved at the task that touches them (noted inline).

---

## Phase A — Foundation

### T01 Init monorepo & tooling
- `git init` + baseline commit; Angular Conventional Commits.
- Scaffold pnpm workspaces: `apps/api`, `apps/gateway`, `packages/{db,shared,config}`, `infra/`, `docs/`, `scripts/`.
- Root `package.json`: `"type": "module"`, workspaces, ESLint 9 flat config, Vitest, `tsx`, `turbo` (optional), TypeScript strict (`module: ESNext`, `moduleResolution: bundler`, `target ES2023`).
- `.gitignore` (`.env`, `node_modules`, `packages/db/src/generated`).
- Verify: `pnpm install && pnpm -r lint && pnpm -r typecheck` clean on the empty skeleton; `git log` shows the initial commit.

### T02 Config package (`packages/config`)
- Zod-validated env schema + fail-fast `loadConfig()` per design §4.1 (includes `JWT_*`, `REFRESH_GRACE_SECONDS`, `TOTP_*`, `S3_*`, `RATE_LIMIT_*`, `IDEMPOTENCY_TTL`, `PAGE_SIZE`, `CORS_ORIGINS`, `LOG_LEVEL`).
- `.env.example` committed; `.env` ignored.
- Verify: unit tests — missing var throws, invalid values throw, defaults apply.

### T03 DB package scaffold (`packages/db`)
- Add `prisma@7`, `@prisma/client@7`, `@prisma/adapter-pg`, `dotenv`, `@types/pg`.
- `prisma/schema.prisma` from design §2.3; `prisma.config.ts` from design §2.1; `src/client.ts` singleton (driver adapter).
- `prisma/migrations/` initial migration: schema + `CREATE EXTENSION postgis/citext` + GiST index + `lower(email)` unique index (post-migration SQL per design §2.4).
- `prisma/seed.ts`: seed the reserved anonymous replacement `User` (fixed `ANONYMOUS_USER_ID`).
- Verify: `npx prisma generate` succeeds (client in `src/generated/prisma`); `prisma migrate dev` applies cleanly against local PostGIS; `prisma db seed` runs (v7: explicit seed).

---

## Phase B — Shared building blocks

### T04 Shared errors, pagination, constants (`packages/shared`)
- `AppError` hierarchy + factories + Prisma error mappers (`P2002`→409, `P2025`→404/409) per design §4.2 and §7.
- Pagination helpers (page-number + cursor) with `{ data, meta }` builders; `PAGE_SIZE` wiring.
- Constants: enums (`ContractStatus`, `PriceType`, `Proficiency`, `YearsExperience`), `ANONYMOUS_USER_ID`, error codes.
- Verify: unit tests for each mapper and pagination builder.

### T05 Shared OCC + ETag/If-Match helpers
- `parseIfMatch()` (missing→428, malformed→400, ok→int) and `setETag()` per design §4.3.
- Generic `applyOptimisticUpdate()` → executes Prisma `updateMany({ where: { id, version }, data: { ..., version: { increment: 1 } } })`, returns updated row or throws `PreconditionFailed(currentVersion)`.
- Verify: unit tests — 428/400/412 paths, currentVersion populated.

### T06 Shared Zod schemas + OpenAPI generation
- Zod request/response schemas per endpoint (register/login/refresh, profile, skill, gig, contract, review, chat, media, TOTP) with camelCase keys and the `price` string-decimal refinement.
- Wire `@asteasolutions/zod-to-openapi` to emit `docs/openapi.json`; add `pnpm -F api openapi` script.
- Verify: schema unit tests; `openapi.json` regenerates and is lint-valid (no `snake_case` keys).

### T07 Shared idempotency service
- `IdempotencyKey` store + middleware logic (keyHash scope `userId`+`operation`, requestHash compare, replay / 409 on mismatch) per design §4.4; TTL ~24h.
- Verify: unit — replay returns stored body, different body → 409, TTL expiry, concurrent insert falls back to stored reply.

---

## Phase C — REST API (`apps/api`)

### T08 Express skeleton + conventions middleware
- Express app: helmet, CORS (allow-listed), `requestId` (pino), central error middleware (envelope), JSON body parser (400 on malformed).
- Route base `/v1`; strict routing (404 on trailing slash).
- `GET /v1/health/live` and `GET /v1/health/ready` (readiness 503 on down deps).
- Verify: supertest — envelope shape, 404 on `/v1/auth/login/`, readiness 200/503.

### T09 Auth — register/login/user
- `POST /v1/auth/register` (argon2id, tri-profile transaction) → `{ accessToken, refreshToken, user }`, 201.
- `POST /v1/auth/login` (no 2FA path) → tokens; wrong creds → 401; inactive → 401.
- `GET /v1/auth/user`.
- JWT issuance (access + hashed refresh persistence).
- Verify: integration — register creates all four rows atomically; login happy/invalid; `passwordHash` never returned.

### T10 Auth — refresh (+grace), logout
- `POST /v1/auth/refresh` rotation + `REFRESH_GRACE_SECONDS` idempotent concurrent handling + family revoke on reuse (design §5.3).
- `POST /v1/auth/logout` revokes refresh (204).
- Verify: integration — rotate works; concurrent refresh (two `Promise.all`) does not revoke family; reuse-after-grace revokes family.

### T11 Auth — change-email/change-password/delete-account/update-location
- `POST /v1/auth/change-email` (OQ-3: no email send for now — flag), `POST /v1/auth/change-password` (revoke all refresh).
- `POST /v1/auth/delete-account` → anonymize transaction (design §5.7, §2.4), 204.
- `PATCH /v1/auth/update-location` (requires `If-Match`, returns `User`, `ETag`).
- Verify: integration — password change revokes sessions; delete-account reassigns messages to `ANONYMOUS_USER_ID`, retains profile, excludes from talent search.

### T12 TOTP — setup/confirm/verify/disable/recovery + anti-bruteforce
- `setup`/`confirm`/`disable`/`recovery` + 2-step login (`{requires2fa,tempToken}` → `/verify`) per design §5.4.
- Per-account `failedAttempts` + `lockedUntil` backoff (OQ-1 thresholds here).
- Verify: integration — full 2FA flow; recovery-code fallback; 6 wrong codes → locked/backoff.

### T13 Media presign
- `POST /v1/media/presign` → `{url, key, headers}` with scope/type/size allow-list + user key-namespace scoping (design §4.5); S3 (MinIO in dev) abstraction.
- Verify: integration — presigned URL works against MinIO; disallowed content type → 422; foreign key prefix rejected.

### T14 Profiles
- `GET /v1/profile/retrieve` (+ `gigCount`), `PATCH /v1/profile/update` (presigned pic key, `If-Match`, onboarding rules, returns `version`).
- Verify: integration — retrieve shape; update enforces onboarding; stale `If-Match` → 412 + currentVersion.

### T15 Skills
- `search` (geo), `list`, `retrieve/:skillId`, `create`, `update/:skillId` (`If-Match`), `delete/:skillId` (`If-Match`), `my-skills`.
- Verify: integration — CRUD + ownership (403 on other's skill) + geo search + 412 on stale update.

### T16 Gigs
- `list`, `retrieve/:gigId` (+ `talentInfo`), `create` (price string-decimal, `gigSecondImg`), `update` (`If-Match`), `delete` (`If-Match`), `search` (active-only), `my-gigs`.
- Verify: integration — price `"1500.00"` round-trips; `isActive` filtering; `talentInfo` location GeoJSON `[lon,lat]`; owner-only; 412.

### T17 Contracts — CRUD + access control
- `list` (filters + enriched list item), `retrieve`, `create` (`Idempotency-Key`), `update` (`If-Match`), `delete` (`If-Match`).
- Access-control query (client / talent / chat participant) per design §5.8/§3.2.
- Verify: integration — filters; access matrix (403 for outsiders); idempotent create replay; stale delete → 412.

### T18 Contracts — accept (concurrency-safe)
- `PATCH /v1/contracts/accept/:contractId` atomic `updateMany({ where:{id,version,status:Propuesta,clientId:null}, data:{clientId,status:Activo}})` + `ContractCrossReview` creation.
- `Idempotency-Key`; talent-cannot-accept-own-gig → 403/409; state machine + 409 on illegal transitions.
- Verify: **concurrency test** — two clients `Promise.all` accept → exactly one 200, other 409/412; stale `If-Match` → 412.

### T19 Reviews
- `list?gig=`, `retrieve/:reviewId`, `update/:reviewId` (caller's side only, `If-Match`), `my-reviews` (filters). Creation stays out of scope (lifecycle-driven).
- Verify: integration — side-scoped update (client can't write talent fields); 412; filters.

### T20 Talents search + geospatial helpers
- `$queryRaw` `searchByDistance` helper (ST_DWithin/ST_Distance, `geography` semantics, 5 km default, stored-location fallback).
- `GET /v1/talents/search` (exclude `isAnonymous`, distance-ordered).
- Verify: integration with fixtures — distance order + anonymous exclusion; both-coords override; GiST index in use (EXPLAIN).

### T21 Chat REST
- `GET /v1/chat/rooms`, `POST /v1/chat/rooms/create` (`Idempotency-Key`, idempotent per pair, talent-own-gig → 403), `GET /v1/chat/rooms/:roomId/messages` (`afterId` cursor), `POST .../messages` (content 1–10000, contract∈room.gig, `messageId` dedupe).
- Verify: integration — room reuse returns 200 same room; membership enforcement; contract validation; cursor pagination; duplicate `messageId` not double-inserted.

---

## Phase D — Gateway (`apps/gateway`)

### T22 Socket.IO gateway — auth & rooms
- `io.use` JWT handshake; `room:join`/`room:leave` with membership check; Redis `socket.io-redis-adapter`.
- Verify: socket.io-client — invalid token rejected; non-member join rejected; two gateway replicas share rooms.

### T23 Socket.IO gateway — messages & presence
- `message:send {messageId, roomId, content, contractId?, attachment?}` → same validations as REST, dedupe, ack stored `Message`; `message:new` fan-out; `typing:*`; presence.
- Verify: socket.io-client — send/ack, `messageId` dedupe, contract∈gig validation, redis-adapter fan-out with 2 replicas.

---

## Phase E — Infra, tests, docs, CI

### T24 Infra — docker-compose + Dockerfiles
- `infra/docker-compose.yml` (postgis, redis, minio, migrate one-shot `migrate deploy` + `db seed`, api, gateway, nginx `/v1` + `/socket.io`).
- `Dockerfile.api`, `Dockerfile.gateway`, healthchecks (`/v1/health/live`, `/v1/health/ready`), `.dockerignore`.
- Verify: `docker compose up` → healthy; manual register→gig→contract→chat-over-socket smoke pass.

### T25 Tests — concurrency, geo, e2e
- Consolidate concurrency (accept, concurrent profile edits), geospatial fixtures, and end-to-end scenario tests (design §8).
- Verify: full `pnpm -r test` green; OCC/412, idempotency, dedupe, anonymization covered.

### T26 Docs — OpenAPI, ADRs, README
- Regenerate `docs/openapi.json` from Zod; write ADRs (modular monolith, JWT+refresh, OCC, idempotency, `/v1`+camelCase, Decimal-as-string); rewrite README (Node stack, `/v1`, env, run).
- Verify: OpenAPI in sync with Zod (CI check); ADRs reviewed; README runnable.

### T27 CI pipeline
- Lint + `tsc --noEmit` + `prisma generate` + `prisma migrate diff --from-config-datasource --to-config-datasource --exit-code` + format + tests + openapi-sync check.
- Verify: CI green on a PR with a deliberate failure rejected.

---

## Task dependency graph (summary)

```
T01 → T02,T03 → T04 → T05,T06,T07 → T08 → T09 → T10 → T11 → T12
T14 → T15 → T16 → T17 → T18 → T19 → T20 → T21 → T22 → T23
T13, T20 can run in parallel once T08 is up.
T24 after T08+T22; T25 after T18/T19/T20/T23; T26 after T06; T27 last.
```

## Outstanding decisions to close during execution
- **OQ-1** JWT lifetimes + rate-limit thresholds → close in T02/T12.
- **OQ-2** `tags` jsonb vs string → close in T06/T16.
- **OQ-3** `change-email` re-verification → close in T11.
- **OQ-4** chat pagination cursor vs page-number → close in T21.