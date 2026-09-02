# PaHoy Backend — Node.js Refactor Plan

Greenfield rewrite of the Django/DRF backend into a TypeScript modular monolith + realtime gateway. Source of truth: `api-spec.json` + `README.md`, target contract in `README-UPDATE.md`.

## 1. Goal & scope

Reimplement the location-aware freelancing marketplace (auth, profiles, skills, gigs, contracts, reviews, talents, chat) on Node.js 24 with Prisma + PostgreSQL/PostGIS, adding TOTP 2FA, Socket.IO chat, presigned-S3 uploads, and Docker local dev. Production target is containers (ECS/EKS/Docker).

**In scope:** all 8 REST groups (+ health), JWT auth + TOTP, chat gateway, media presign, Prisma schema + migrations, Docker/CI, docs.
**Out of scope:** Blog/Knowledge/Support/Billing/Payment APIs (models only if cheap), Elastic Beanstalk, VPC/IAM/terraform, frontend.

## 2. Confirmed decisions

| Decision | Choice |
|---|---|
| Service topology | Modular monolith (REST API) + separate Socket.IO gateway process |
| Language | TypeScript (strict) + **Zod** validation |
| JWT | Access (~15m) + rotating refresh (~7d), refresh hashed in Postgres, revocable |
| TOTP 2FA | Optional per-user, 2-step login, recovery codes |
| API prefix | Drop `/api/` |
| Uploads | Presigned S3 URLs (`/media/presign/`) |
| Data | Greenfield (no migration) |
| Realtime | Redis now (Socket.IO adapter + pub/sub) |
| Deployment | Containers: Dockerfiles + docker-compose (local), ECS/EKS (prod) |

## 3. Deviations from current contract (flag to client)

1. **Prefix dropped** — `/api/auth/…` → `/auth/…`; new `GET /health/`.
2. **Auth scheme** — `Authorization: Bearer <access_token>` (replaces DRF `Token <token>`).
3. **Token endpoints** — `token/obtain` removed (login covers it); `token/refresh` → `POST /auth/refresh/` (returns new access + rotated refresh); `token/logout` merged into `POST /auth/logout/` (revokes refresh). Token shape → `{ access_token, refresh_token, user }`.
4. **Uploads** — `multipart/form-data` binary fields (profile_pic, gig images, message attachment) replaced by presigned S3 upload + URL/key in JSON payload.
5. **`rooms/create`** — keep `POST /chat/rooms/create/` (README authoritative; missing from `api-spec.json`).

## 4. Architecture

```text
            ┌─────────────────────────────────────────────────┐
 clients ─► │  API Gateway (reverse proxy / LB)              │
            └───────┬──────────────────────────┬─────────────┘
                    │ REST /auth /profile /... │ WebSocket (Socket.IO)
                    ▼                          ▼
         ┌────────────────────┐      ┌─────────────────────────┐
         │ apps/api (Express) │      │ apps/gateway (Socket.IO)│
         │ modular monolith   │      │ auth via JWT handshake  │
         └─────────┬──────────┘      └───────────┬─────────────┘
                   │      packages/db (Prisma)    │
                   ▼              ▼               │
         ┌────────────────────────────────────┐   │
         │ PostgreSQL + PostGIS               │   │
         │ Redis (pub/sub + socket.io adapter)│◄──┘
         │ S3 (MinIO dev / AWS prod)          │
         └────────────────────────────────────┘
```

### Repo layout (pnpm workspaces)

```text
pahoy-backend/
├── apps/
│   ├── api/            # Express REST monolith (domain modules)
│   └── gateway/        # Socket.IO gateway
├── packages/
│   ├── db/             # Prisma schema, migrations, seed, client
│   ├── shared/         # Zod schemas, TS types, errors, pagination, constants
│   └── config/         # Zod-validated env
├── infra/              # docker-compose.yml, Dockerfile.api, Dockerfile.gateway, nginx
├── docs/               # regenerated OpenAPI, ADRs
└── scripts/            # dev bootstrap
```

- **pnpm workspaces** (npm fallback acceptable; single lockfile). Monorepo tooling via `turbo` optional.
- Gateway imports `packages/db` + `packages/shared`; no HTTP calls between api and gateway (both own the DB + Redis directly for v1; introduce a msg bus only if a bounded context must own writes exclusively).

## 5. Data model (Prisma / Postgres)

Single Prisma schema in `packages/db`. UUID PKs, `created_at`/`updated_at` on all. Enums: `ContractStatus { Proposal, Active, Concluded, Confirmed, Dispute, Canceled }`, `PriceType { Fixed, Hourly }`, `Proficiency { 1..5 }`, `YearsExperience { 0,1,3,5,7 }`. **All enum values and schema properties are English** (decision recorded in `AGENTS.md`).

| Model | Key fields / notes |
|---|---|
| `User` | username (unique), email (unique, case-insensitive `citext`), password_hash, location (PostGIS point), is_staff, is_active, is_anonymous, created_at |
| `RefreshToken` | token_hash, user_id, expires_at, rotated_from_id, revoked_at, family_id |
| `TotpCredential` | user_id, secret (encrypted), confirmed, created_at |
| `RecoveryCode` | user_id, code_hash, used_at |
| `Profile` | user_id (1:1), first_name, last_name, birth_date, bio, phone_number, document_id, profile_pic, kyc_verified, kyc_verified_date, onboarding_complete |
| `ClientProfile` | profile_id (1:1) |
| `TalentProfile` | profile_id (1:1) |
| `Skill` | talent_id, name, description, proficiency, years |
| `Gig` | talent_id, name, description, gig_front_img, gig_secong_img, gig_third_img, price (Decimal), price_type, is_active, tags (jsonb) |
| `Contract` | gig_id, client_id (nullable), status, price, price_type, created_at, updated_at |
| `ContractCrossReview` | contract_id (1:1), client_review, client_satisfaction, talent_review, talent_satisfaction |
| `ChatRoom` | name, gig_id (nullable), client_user_id, is_active, participants (m2m to User) |
| `ChatRoomParticipant` | room_id, user_id (join, composite unique) |
| `Message` | room_id, sender_id, contract_id (nullable), content, attachment, created_at |

**PostGIS:** Prisma has no first-class geometry. Use `Unsupported("geometry(Point, 4326)")?` for `User.location`; all geospatial search (skills/gigs/talents) via `$queryRaw` with `ST_DWithin` + `ST_Distance`, ordered by distance. Enable PostGIS in the Postgres image (`postgis/postgis:16-3.4`).

**Deletion semantics (per README):** deleting a User soft-anonymizes (sets `is_anonymous`, nulls PII, reassigns Messages to an anonymous replacement User, retains Profile). Never cascade-hard-delete users with messages/reviews.

## 6. API contract (final)

Response conventions preserved: success DRF-style; errors `{ "detail": "…" }` or `{ "field": ["…"] }` (Zod errors mapped); pagination `{ count, next, previous, results }` (page size 20; chat messages use `after_id` cursor, newest first). All routes require `Bearer` JWT unless marked public.

### Health
- `GET /health/` *(public)* → `{ status, db, redis }` (liveness/readiness)

### Auth
- `POST /auth/register/` *(public)* `{username, email, password, password_confirm}` → `{access_token, refresh_token, user}` · creates `User`+`Profile`+`ClientProfile`+`TalentProfile`
- `POST /auth/login/` *(public)* `{email, password}` → tokens, or `{ requires_2fa: true, temp_token }`
- `POST /auth/totp/verify/` *(public)* `{temp_token, code}` or `{recovery_code}` → tokens
- `POST /auth/refresh/` *(public)* `{refresh_token}` → rotated tokens
- `POST /auth/logout/` `{refresh_token}` → revoke
- `GET /auth/user/` → `User`
- `POST /auth/change-email/` `{password, new_email, new_email_confirm}`
- `POST /auth/change-password/` `{current_password, new_password, new_password_confirm}`
- `POST /auth/delete-account/` `{password}` → 204 (anonymize)
- `PATCH /auth/update-location/` `{latitude, longitude}`
- `POST /auth/totp/setup/` → `{secret, otpauth_url}`
- `POST /auth/totp/confirm/` `{code}` → `{recovery_codes: []}` (activates)
- `POST /auth/totp/disable/` `{password, code}`
- `POST /auth/totp/recovery/` `{password}` → regenerate codes

### Media
- `POST /media/presign/` `{ key?, content_type, scope }` → `{url, key, headers}` (scoped to authenticated user, short TTL, size/type allow-list)

### Profiles / Skills / Gigs / Contracts / Reviews / Talents / Chat
Same paths and shapes as `api-spec.json` with `/api/` stripped (see §2). Contract access control, chat room membership/creation rules, and talant `is_anonymous` exclusions preserved exactly:
- `GET /profile/retrieve/`, `PATCH /profile/update/`
- `GET/POST /skills/…` (search, list, retrieve, create, update, delete, my-skills)
- `GET/POST/PATCH/DELETE /gigs/…` (list, retrieve, create, update, delete, search, my-gigs)
- `GET/POST/PATCH/DELETE /contracts/…` (list, retrieve, create, update, delete, accept)
- `GET/PATCH /reviews/…` (list, retrieve, update, my-reviews)
- `GET /talents/search/`
- `GET /chat/rooms/`, `POST /chat/rooms/create/`, `GET/POST /chat/rooms/{room_id}/messages/`

## 7. Auth & TOTP flows

- **Register:** validate (Zod) → hash password (argon2id) → tx create `User`+`Profile`+`ClientProfile`+`TalentProfile` → issue access + refresh.
- **Login (no 2FA):** verify password → `{access_token, refresh_token, user}`.
- **Login (2FA):** verify password → issue short-lived `temp_token` (single-use, ~5m) → `{requires_2fa}`; `POST /auth/totp/verify/` checks TOTP (or recovery code via `POST /auth/totp/recovery` fallback) → issue tokens.
- **Refresh:** rotate refresh (new hash, link `rotated_from`, revoke old); detect reuse → revoke family.
- **TOTP setup:** generate secret → return `otpauth://` URL; `confirm` verifies a code before activating (no partial state).
- **Recovery codes:** 8 codes, hashed, shown once; regenerate invalidates old set.

## 8. Socket.IO gateway (event contract)

- **Auth:** JWT in `auth` handshake (`io.use` verifies access token; accept refresh only via explicit REST re-auth).
- **Events:** `room:join {roomId}`, `room:leave {roomId}`, `message:send {roomId, content, contractId?, attachment?}`, `server → message:new {message}`, `typing:start/stop`, `presence:{roomId}`.
- **Rules:** sender derived from token (never client-supplied); membership enforced; optional `contractId` validated to belong to the room's gig; attachment is a presigned URL/object key produced via `/media/presign/`.
- **Redis:** `socket.io-redis-adapter` for multi-instance fan-out; pub/sub channel for future cross-service notifications.

## 9. Docker / infra

`infra/docker-compose.yml` services: `postgres` (postgis), `redis`, `minio` (S3), `api` (Dockerfile), `gateway` (Dockerfile), `migrate` (one-shot `prisma migrate deploy` + seed). `.env.example` with Zod-validated config (`DATABASE_URL`, `REDIS_URL`, `S3_*`, `JWT_*`, `TOTP_*`, `SECRET_KEY`, `CORS_ORIGINS`). Prod: `Dockerfile` per app + healthchecks; S3 = AWS S3, Postgres = RDS (PostGIS), Redis = ElastiCache.

## 10. Cross-cutting

- **Validation:** all request bodies/params via shared Zod schemas (derive OpenAPI from them or keep `docs/openapi.json` in sync manually).
- **Errors:** centralized error middleware → DRF-compatible `{detail}`/field maps; 404/400/401/500 semantics matched.
- **Logging:** pino (structured) + request id; redact tokens/passwords.
- **Security:** helmet, cors (allow-listed), express-rate-limit (login/TOTP aggressive), argon2id, TOTP secret encrypted at rest, refresh hashed (sha256), UUIDs opaque.
- **Config:** `packages/config` Zod env parser, fail-fast on missing vars.

## 11. Testing & validation

- **Unit:** Vitest for services, Zod schemas, auth (mock Prisma/redis).
- **Integration:** `supertest` against `apps/api` with dockerized PostGIS + Redis (testcontainers or compose); contract tests assert DRF response/pagination shape.
- **Gateway:** `socket.io-client` tests for join/send/membership/reject rules.
- **Geospatial:** integration tests for `dwithin` search ordering (insert fixtures, assert distance order, `is_anonymous` exclusion).
- **CI:** lint (ESLint) + typecheck (`tsc --noEmit`) + `prisma migrate diff`/format check + tests on PR.

## 12. Rollout & migration path

Greenfield: `prisma migrate dev` generates baseline; seed script for local dev. Deploy order: provision Postgres(PostGIS)+Redis+S3 → run `migrate deploy` → ship `api` → ship `gateway` → switch LB to drop `/api/` path. No legacy data migration. Keep old Django behind a feature flag/URL until parity verified (optional, if a live instance exists).

## 13. Failure modes

- **Token replay:** rotate refresh + family revocation on reuse detection.
- **TOTP lockout:** recovery codes + rate limiting; `temp_token` single-use/short-TTL.
- **Socket auth expiry:** gateway refuses after access expiry; client re-authenticates via `/auth/refresh/` (or short-lived socket token).
- **Message/contract integrity:** reject message whose contract doesn't belong to the room's gig; reject room create by a talent for their own gig.
- **Partial register:** transactional User+Profile+roles creation; no orphan profiles.

## 14. Open questions (non-blocking)

- Exact JWT lifetimes (default 15m/7d) and rate-limit thresholds — confirm.
- `tags` storage type (jsonb array vs string) — preserving current serializer behavior.
- Whether `change-email` requires re-verification/sending an email (currently no email infra).

## 15. Ordered tasks

1. Scaffold pnpm monorepo (`apps/api`, `apps/gateway`, `packages/{db,shared,config}`), TS strict + ESLint + turbo.
2. `packages/config` env validation + `.env.example`.
3. `packages/db`: Prisma schema (§5), PostGIS enable SQL, initial migration + seed.
4. `packages/shared`: Zod schemas per OpenAPI object + request bodies; error/pagination helpers; shared TS types.
5. `apps/api` skeleton: Express app, helmet/cors/rate-limit, pino, error middleware, `/health/`.
6. Auth module: register/login/refresh/logout + JWT issuance (argon2id), `/auth/*` (change email/password, delete/anonymize, update-location).
7. TOTP module: setup/confirm/disable/recovery + 2-step login integration.
8. Profiles + Skills + Gigs modules (incl. image presign wiring, gig_count).
9. Contracts + Reviews modules (lifecycle, access-control query, `accept`).
10. Talents search + shared geospatial `$queryRaw` helpers (ST_DWithin/ST_Distance).
11. Chat REST (rooms list/create, messages cursor sync, send) + membership/contract validation.
12. `apps/gateway`: Socket.IO server, JWT handshake, room join/leave, message relay, Redis adapter, typing/presence.
13. Media module: `/media/presign/` + S3/MinIO storage abstraction.
14. `infra/`: docker-compose (postgis, redis, minio, api, gateway, migrate) + Dockerfiles + healthchecks.
15. Tests: Vitest unit + supertest/socket.io integration + geospatial fixtures (§11).
16. Docs: regenerate `docs/openapi.json` (no `/api/`, + health/totp/media), update README, ADRs for key decisions.
17. CI: lint/typecheck/test/migrate-check pipeline.

## 16. Validation criteria (done when…)

- All 8 REST groups + health + auth/TOTP/media endpoints pass contract tests matching this plan.
- Geospatial search returns distance-ordered results and excludes anonymous profiles.
- TOTP 2-step login + recovery-code fallback verified end-to-end.
- Socket.IO membership/contract constraints enforced; Redis adapter fan-out works with 2 gateway replicas.
- `docker compose up` brings a working local stack (register → create gig → contract → chat over sockets).