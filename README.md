# PaHoy Backend

Location-aware freelancing marketplace backend written on **Node.js 24 + TypeScript** as a modular monolith + Socket.IO gateway, following a **Spec-Driven Development (SDD)** lifecycle.

> **Status:** implementation in progress (SDD phase 1–2 complete and approved). T01–T25 landed: monorepo scaffold, `@pahoy/config`, `@pahoy/db` (Prisma 7 schema + PostGIS + geo helper + chat store), `@pahoy/shared` (errors, pagination, OCC, schemas + OpenAPI, idempotency, chat core), `apps/api` (health + full auth incl. TOTP, media, profiles, skills, gigs, contracts, reviews, talents, chat), `apps/gateway` (Socket.IO handshake, rooms, messages, typing, presence), infra (Dockerfiles + compose + nginx), and **consolidated tests** (concurrency, geospatial, end-to-end scenario). The stack and layout below are the target per the approved design.

## Documentation / source of truth

| Doc | Purpose |
|---|---|
| `.kilo/specs/pahoy-refactor/requirements.md` | Approved requirements (behavior + contract, OCC, idempotency). |
| `.kilo/specs/pahoy-refactor/design.md` | Approved design: architecture, data model (Prisma 7), `/v1` contract, flows. |
| `.kilo/specs/pahoy-refactor/tasks.md` | Ordered, atomic implementation tasks (T01–T27). |
| `.kilo/agent/spec-executor.md` | Agent rules: review/approval after each task, commit-message approval gates. |
| `.kilo/pahoy-refactor-plan.md` | Original decision record and rationale behind the rewrite. |

> **`api-spec.json`** is the legacy DRF OpenAPI contract. It is **temporarily ignored** (not authoritative) while the refactor proceeds; it is kept in the repo only for potential future context.

## Target stack (per design)

- Node.js 24, TypeScript (strict), Express, Zod validation
- Prisma ORM 7 (`prisma-client` generator + `@prisma/adapter-pg`) on PostgreSQL + PostGIS
- Redis (Socket.IO adapter + pub/sub), Socket.IO realtime gateway
- JSON Web Tokens (access + rotating refresh), optional TOTP 2FA
- S3 presigned uploads (MinIO in dev), Docker Compose / ECS-EKS targets

## Target repo layout (per design)

```text
pahoy-backend/
├── apps/
│   ├── api/            # Express REST monolith (domain modules)
│   └── gateway/        # Socket.IO gateway
├── packages/
│   ├── db/             # Prisma schema, migrations, seed, client
│   ├── shared/         # Zod schemas, TS types, errors, pagination, idempotency
│   └── config/         # Zod-validated env
├── infra/              # docker-compose.yml, Dockerfiles, nginx
├── docs/               # generated OpenAPI, ADRs
└── scripts/            # dev bootstrap
```

## Development workflow (SDD)

1. **Requirements** → `.kilo/specs/<feature>/requirements.md` (approval gate).
2. **Design** → `.kilo/specs/<feature>/design.md` (approval gate).
3. **Tasks** → `.kilo/specs/<feature>/tasks.md`; execution is handled by the `spec-executor` agent which follows project rules:
   - Implement tasks **one at a time**, verifying each with tests/typecheck/lint.
   - **Review & approval required after each task** before moving on.
   - After approval, **propose a commit message** (Angular Conventional Commits).
   - **Commit only after the commit message is approved.**

## Conventions

- Electron-free, strict TypeScript; `commit messages follow Angular Conventional Commits` (e.g. `feat(auth): add JWT refresh rotation`).
- Do not commit secrets or `.env` files — sensitive values come from environment variables (`.env.example` documents expected keys).
- Contract per design: `/v1` routes, camelCase JSON, no trailing slashes, standard error/pagination envelopes, OCC via `ETag`/`If-Match`, idempotency keys, `Decimal` money serialized as a string.

## Setup

`infra/docker-compose.yml` provides PostGIS, Redis, MinIO, a one-shot `migrate` service (`prisma migrate deploy` + `prisma db seed`), `api`, `gateway`, and nginx (`/v1` + `/socket.io`):

```bash
docker compose -f infra/docker-compose.yml up --build
# nginx → http://localhost:8080 ; api → :4000 ; gateway → :4001 ; minio console → :9001
```

> ⚠️ The comprehensive migration set is generated at **T27**; until then the `migrate` service applies only the initial migration, so a from-scratch compose smoke is fully valid only after T27.

Optionally run the DB package directly (with `DATABASE_URL` pointing at a PostGIS instance):

```bash
pnpm db:generate   # generate the Prisma client (into src/generated, git-ignored)
pnpm db:migrate    # prisma migrate dev — apply migrations
pnpm db:seed       # prisma db seed — reserved anonymous user
```

## License

MIT