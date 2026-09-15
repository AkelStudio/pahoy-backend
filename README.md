# PaHoy Backend

Location-aware freelancing marketplace backend — **Node.js 24 + TypeScript**, a
modular-monolith REST API (Express) plus a Socket.IO realtime gateway, with
PostgreSQL/PostGIS, Redis, JWT auth (incl. TOTP 2FA), and presigned S3 uploads.
Built with **Spec-Driven Development**.

> **Status:** implementation complete (T01–T27). Monorepo scaffold, `@pahoy/config`,
> `@pahoy/db` (Prisma 7 schema + comprehensive migration + PostGIS + geo helper +
> chat store), `@pahoy/shared` (errors, pagination, OCC, schemas + OpenAPI,
> idempotency, chat core), `apps/api` (health + full auth incl. TOTP, media,
> profiles, skills, gigs, contracts, reviews, talents, chat), `apps/gateway`
> (Socket.IO handshake, rooms, messages, typing, presence), infra (Dockerfiles +
> compose + nginx), consolidated tests, docs (ADRs + front-end guide), and CI.

## Contents

- [Stack](#stack)
- [Repository layout](#repository-layout)
- [Quick start](#quick-start)
- [Environment variables](#environment-variables)
- [API contract at a glance](#api-contract-at-a-glance)
- [Testing](#testing)
- [Documentation](#documentation)
- [Front-end integration](#front-end-integration)
- [Conventions](#conventions)

## Stack

| Concern                  | Choice                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------- |
| Runtime                  | Node.js 24, TypeScript (strict), ESM                                                                    |
| HTTP                     | Express 4 + Zod validation                                                                              |
| Data                     | PostgreSQL + PostGIS via Prisma ORM 7 (`prisma-client` generator + `@prisma/adapter-pg` driver adapter) |
| Cache / realtime fan-out | Redis (Socket.IO adapter)                                                                               |
| Realtime                 | Socket.IO gateway (`apps/gateway`)                                                                      |
| Auth                     | JWT access (~15 m) + rotating refresh (~7 d, hashed, family revocation), optional TOTP 2FA              |
| Uploads                  | S3 presigned PUT (MinIO in dev)                                                                         |
| Tests                    | Vitest + supertest + `socket.io-client`                                                                 |
| Packaging                | pnpm workspaces + Docker Compose                                                                        |

## Repository layout

```text
pahoy-backend/
├── apps/
│   ├── api/            # Express REST monolith (feature modules under src/…)
│   └── gateway/        # Socket.IO gateway (JWT handshake, rooms, messages, presence)
├── packages/
│   ├── db/             # Prisma schema + client, geo helper, chat store, seed
│   ├── shared/         # errors, pagination, OCC, idempotency, Zod schemas, OpenAPI, chat core
│   └── config/         # Zod-validated environment
├── infra/              # docker-compose.yml, Dockerfile.api, Dockerfile.gateway, nginx.conf
├── docs/               # openapi.json, adr/, frontend-integration.md
└── scripts/            # dev bootstrap helpers
```

## Quick start

Requires Node 24 + pnpm 11 (corepack: `corepack enable`).

```bash
pnpm install
pnpm -r typecheck        # strict TS across the workspace
pnpm -r test             # all suites (unit + integration)
pnpm openapi             # regenerate docs/openapi.json from the Zod schemas
```

Run the full stack with Docker Compose (PostGIS, Redis, MinIO, a one-shot
`migrate` service, `api`, `gateway`, nginx):

```bash
docker compose -f infra/docker-compose.yml up --build
#   nginx → http://localhost:8080   (routes /v1 and /socket.io)
#   api   → http://localhost:4000   (health: /v1/health/live, /v1/health/ready)
#   gateway → http://localhost:4001 (Socket.IO)
#   minio console → http://localhost:9001
```

The stack is verified from scratch: the `migrate` service applies the
comprehensive migration + seed, every service reports healthy, and a
register → gig → contract → accept → chat smoke passes over both REST (`/v1`) and
Socket.IO (`/socket.io`).

Or run the DB package directly against a PostGIS instance (`DATABASE_URL` set):

```bash
pnpm --filter @pahoy/db db:generate   # Prisma client → packages/db/src/generated (git-ignored)
pnpm --filter @pahoy/db db:migrate    # prisma migrate dev
pnpm --filter @pahoy/db db:seed       # reserved anonymous replacement user
```

## Environment variables

All configuration is validated at boot by `@pahoy/config` (fail-fast). Copy
`.env.example` → `.env` and fill the required values:

| Variable                                       | Required | Default                     | Notes                                                                    |
| ---------------------------------------------- | -------- | --------------------------- | ------------------------------------------------------------------------ |
| `NODE_ENV`                                     | no       | `development`               | `development` \| `test` \| `production`                                  |
| `PORT`                                         | no       | `4000`                      | API port                                                                 |
| `GATEWAY_PORT`                                 | no       | `4001`                      | Socket.IO gateway port                                                   |
| `LOG_LEVEL`                                    | no       | `info`                      | pino level                                                               |
| `DATABASE_URL`                                 | **yes**  | —                           | Postgres/PostGIS connection string                                       |
| `REDIS_URL`                                    | no       | `redis://localhost:6379`    | Redis                                                                    |
| `JWT_SECRET`                                   | **yes**  | —                           | ≥ 32 chars                                                               |
| `JWT_ACCESS_TTL`                               | no       | `15m`                       | access token lifetime                                                    |
| `JWT_REFRESH_TTL`                              | no       | `7d`                        | refresh token lifetime                                                   |
| `REFRESH_GRACE_SECONDS`                        | no       | `30`                        | concurrent-refresh grace window                                          |
| `TOTP_ISSUER`                                  | no       | `PaHoy`                     | otpauth issuer label                                                     |
| `TOTP_ENCRYPTION_KEY`                          | **yes**  | —                           | ≥ 32 chars (AES-256 key for TOTP secrets)                                |
| `S3_ENDPOINT` / `S3_BUCKET` / `S3_REGION`      | no       | MinIO dev defaults          | server-side S3 (bucket ops)                                              |
| `S3_PUBLIC_ENDPOINT`                           | no       | falls back to `S3_ENDPOINT` | host **signed into presigned URLs**; must be client-reachable (ADR 0009) |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`    | no       | `minioadmin`                | dev                                                                      |
| `S3_PRESIGN_TTL`                               | no       | `900`                       | presign TTL (seconds)                                                    |
| `CORS_ORIGINS`                                 | no       | `*`                         | comma-separated allow-list                                               |
| `RATE_LIMIT_*`, `IDEMPOTENCY_TTL`, `PAGE_SIZE` | no       | sensible defaults           | see `.env.example`                                                       |

## API contract at a glance

- **Prefix `/v1`**, no trailing slashes; **camelCase** JSON.
- Auth: `Authorization: Bearer <accessToken>`; refresh via `POST /v1/auth/refresh`.
- Success: collections use `{ data, meta: { page, pageSize, total, totalPages } }`;
  chat messages use `{ data, meta: { nextCursor } }`.
- Errors: `{ error: { code, message, details?, currentVersion?, requestId? } }`.
- **OCC**: reads return `ETag: v<n>` + `version`; writes require `If-Match`
  (428 missing, 400 malformed, 412 stale with `currentVersion`).
- **Idempotency**: `Idempotency-Key` on contract create/accept + chat room
  create/message send; chat messages also dedupe on `messageId`.
- **Money** is a `Decimal(12,2)` serialized as a **string** (e.g. `"1500"`).
- **Enums** are English (`ContractStatus { Proposal, Active, Concluded, Confirmed,
Dispute, Canceled }`, `PriceType { Fixed, Hourly }`).
- The full, generated contract lives in [`docs/openapi.json`](docs/openapi.json).

Endpoint groups: `auth` (+ TOTP), `media`, `profile`, `skills`, `gigs`,
`contracts`, `reviews`, `talents`, `chat`, and `health`.

## Testing

`pnpm -r test` runs every suite. Integration tests run against a live
PostgreSQL/PostGIS (and Redis/MinIO for the gateway/media suites). Coverage
includes happy paths, auth/ownership, filters, envelopes, OCC (`412`/`428`),
idempotency replay/`409`, `messageId` dedupe, geospatial ordering +
`isAnonymous` exclusion with a GiST `EXPLAIN` assertion, gateway handshake + 2-replica
fan-out, and an end-to-end marketplace scenario.

## Continuous integration

`.github/workflows/ci.yml` runs on pushes to `main` and on pull requests, against
PostGIS + Redis + MinIO service containers:

1. `pnpm install --frozen-lockfile`
2. `pnpm -r lint`
3. `pnpm -r typecheck`
4. `pnpm --filter @pahoy/db db:generate`
5. `prisma migrate deploy` + `db seed`
6. **migration drift gate** — `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` (nonzero exit on drift)
7. `pnpm format:check` (Prettier)
8. **OpenAPI sync** — `pnpm openapi && git diff --exit-code -- docs/openapi.json`
9. MinIO bucket bootstrap
10. `pnpm -r test`

> **Deviation from the task brief:** the brief listed
> `prisma migrate diff --from-config-datasource --to-config-datasource`, which
> compares the datasource to itself (always empty). We use the meaningful
> `--from-config-datasource --to-schema <schema>` form so real drift fails CI.

Each gate rejects on failure (verified: injected drift → exit 2; a badly
formatted file → `format:check` exit 1).

## Documentation

| Doc                                                            | Purpose                                                                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [`docs/openapi.json`](docs/openapi.json)                       | Generated OpenAPI 3 contract (from the Zod schemas).                                                    |
| [`docs/adr/`](docs/adr/README.md)                              | Architecture Decision Records.                                                                          |
| [`docs/frontend-integration.md`](docs/frontend-integration.md) | **Migration guide for the legacy front-end client** (breaking changes, shapes, phased path, checklist). |
| `.kilo/specs/pahoy-refactor/requirements.md`                   | Approved requirements (behavior + contract).                                                            |
| `.kilo/specs/pahoy-refactor/design.md`                         | Approved design: architecture, data model, `/v1` contract, flows.                                       |
| `.kilo/specs/pahoy-refactor/tasks.md`                          | Ordered implementation tasks (T01–T27).                                                                 |
| `.kilo/pahoy-refactor-plan.md`                                 | Original decision record and rationale.                                                                 |

> `api-spec.json` is the **legacy** DRF OpenAPI contract. It is not
> authoritative; it is kept only for migration context.

## Front-end integration

Consumers of the previous DRF API must migrate — see
[`docs/frontend-integration.md`](docs/frontend-integration.md). In short: `/api/…`
→ `/v1/…` (no trailing slash), `snake_case` → `camelCase`, `Token` → `Bearer`,
DRF pagination → `{ data, meta }`, `{ detail }` errors → `{ error: { code, … } }`,
money → string, plus new `ETag`/`If-Match`, `Idempotency-Key`, presigned uploads,
and the Socket.IO gateway.

## Conventions

- Angular Conventional Commits (e.g. `feat(auth): add refresh rotation`).
- Never commit secrets or `.env` files; values come from environment variables.
- Follow the approved specs; record decisions as ADRs.
