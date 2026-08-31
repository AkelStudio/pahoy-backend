# PaHoy Backend — Node.js Refactor — Design

Feature: `pahoy-refactor`
Status: Draft (Phase 2 — awaiting approval)
Depends on: `requirements.md` (approved).

This document specifies **how** the requirements are implemented. It maps the target architecture to the approved requirements, defines the Prisma data model, the full API contract under `/v1`, key sequence flows (auth, TOTP, contract lifecycle with OCC, chat), and testing/error/documentation/version-control strategies.

---

## 1. Architecture

### 1.1 Topology

Modular monolith (REST) + separate Socket.IO gateway, as in the refactor plan:

```text
            ┌──────────────────────────────────────────────────┐
 clients ─► │  API Gateway (reverse proxy / LB)                │
            └───────┬───────────────────────────┬──────────────┘
                    │ REST /v1/*                │ WebSocket (Socket.IO)
                    ▼                           ▼
         ┌────────────────────┐      ┌──────────────────────────┐
         │ apps/api (Express) │      │ apps/gateway (Socket.IO) │
         │ modular monolith   │      │ auth via JWT handshake   │
         └─────────┬──────────┘      └───────────┬──────────────┘
                   │      packages/db (Prisma)   │
                   ▼              ▼               ▼
         ┌────────────────────────────────────────────────┐
         │ PostgreSQL + PostGIS   Redis (pub/sub+adapter) │
         │ S3 (MinIO dev / AWS prod)                      │
         └────────────────────────────────────────────────┘
```

- `apps/api` and `apps/gateway` both import `packages/db` + `packages/shared`. **No HTTP calls between them**; each owns the DB + Redis directly for v1.
- API Gateway (nginx/LB) routes REST under `/v1/*` to `api`, and upgrades `/socket.io/*` to `gateway`.

### 1.2 Repo layout (pnpm workspaces)

```text
pahoy-backend/
├── apps/
│   ├── api/            # Express REST monolith (domain modules)
│   └── gateway/        # Socket.IO gateway
├── packages/
│   ├── db/             # Prisma schema, migrations, seed, client singleton
│   ├── shared/         # Zod schemas, TS types, errors, pagination, idempotency, constants
│   └── config/         # Zod-validated env
├── infra/              # docker-compose.yml, Dockerfile.api, Dockerfile.gateway, nginx.conf
├── docs/               # generated openapi.json, adr/
└── scripts/            # dev bootstrap
```

- Single lockfile (pnpm, npm fallback). `turbo` optional for task orchestration.
- Strict TypeScript everywhere; ESLint (ESLint 9 flat config) + `tsc --noEmit` in CI.

### 1.3 Module boundaries (apps/api)

Domain modules, each a vertical slice: `auth`, `profiles`, `skills`, `gigs`, `contracts`, `reviews`, `talents`, `chat`, `media`, `health`. Each module exposes a router; shared cross-cutting middleware (auth, Zod validation, `If-Match`/`ETag`, idempotency, rate-limit, error handler) is composed centrally.

---

## 2. Data model (Prisma / PostgreSQL)

Single Prisma schema in `packages/db`. Conventions: UUID string PKs (`@db.Uuid`), `createdAt`/`updatedAt` on all models, `version Int @default(1)` on mutable aggregates, camelCase fields mapped 1:1 to JSON.

### 2.1 Prisma 7 specifics (client & config)

The design targets **Prisma ORM v7** (Rust-free `prisma-client` generator, driver adapters required).

- **Generator:** `prisma-client`; `output` is **required** (client is no longer generated into `node_modules`). Generated client → `packages/db/src/generated/prisma`. No `binaryTargets`/engine flags.
- **Datasource:** `url`/`directUrl`/`shadowDatabaseUrl` are **removed from the schema** and configured in `prisma.config.ts`.
- **Driver adapter required:** PostgreSQL uses `@prisma/adapter-pg` (node-postgres). `packages/db/src/client.ts` exports the singleton:
  ```ts
  import { PrismaClient } from "./generated/prisma/client";
  import { PrismaPg } from "@prisma/adapter-pg";

  const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
  export const prisma = new PrismaClient({ adapter });
  ```
  (For local TLS-off Postgres/PostGIS containers, `PrismaPg` defaults suffice; prod RDS configures SSL per the adapter's connection-pool options.)
- **`packages/db/prisma.config.ts`** (at the `packages/db` package root):
  ```ts
  import "dotenv/config";
  import { defineConfig, env } from "prisma/config";

  export default defineConfig({
    schema: "prisma/schema.prisma",
    migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
    datasource: { url: env("DATABASE_URL") },
  });
  ```
- **ESM:** workspace `"type": "module"`; TS `module: ESNext`, `moduleResolution: bundler`, `target ES2023`, `strict`.
- **CLI/ops in v7:** env vars are **not** auto-loaded (use `dotenv`); `migrate dev`/`db push` no longer auto-run `prisma generate` (run `npx prisma generate` explicitly); seeding is **not** automatic (run `npx prisma db seed` explicitly).
- **No client middleware** (removed in v7) — use **Client Extensions** for cross-cutting query hooks (e.g., anonymize/soft-delete guards).
- Requirements floor: Node ≥ 20.19, TypeScript ≥ 5.4.

### 2.2 Extensions & types
- `CREATE EXTENSION IF NOT EXISTS postgis;` and `CREATE EXTENSION IF NOT EXISTS citext;` run in the initial migration.
- `User.location` uses Prisma `Unsupported("geometry(Point, 4326)")`; accessed only via `$queryRaw` (Prisma cannot filter/order on it).
- `email` uses `@db.Citext` (case-insensitive unique).

### 2.3 Schema (authoritative sketch)

```prisma
generator client {
  provider = "prisma-client"
  output   = "../src/generated/prisma"
}

datasource db {
  provider = "postgresql"
}

enum ContractStatus {
  Propuesta
  Activo
  Concluido
  Confirmado
  Disputa
  Cancelado
}

enum PriceType {
  Fijo
  Horas
}

model User {
  id           String   @id @default(uuid()) @db.Uuid
  username     String   @unique @db.VarChar(150)
  email        String   @unique @db.Citext
  passwordHash String
  location     Unsupported("geometry(Point, 4326)")?
  isStaff      Boolean  @default(false)
  isActive     Boolean  @default(true)
  isAnonymous  Boolean  @default(false)
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
  version      Int      @default(1)

  profile            Profile?
  refreshTokens      RefreshToken[]
  totpCredential     TotpCredential?
  recoveryCodes      RecoveryCode[]
  sentMessages       Message[]            @relation("MessageSender")
  memberships        ChatRoomParticipant[]
  ownedRooms         ChatRoom[]           @relation("ChatRoomClient")
  contractsAsClient  Contract[]           @relation("ContractClient")
  idempotencyKeys    IdempotencyKey[]

  @@index([location])   // GiST — via migration (raw) since Unsupported cannot carry @index
}

model Profile {
  id                 String    @id @default(uuid()) @db.Uuid
  userId             String    @unique @db.Uuid
  firstName          String?
  lastName           String?
  birthDate          DateTime? @db.Date
  bio                String?
  phoneNumber        String?
  documentId         String?   @db.VarChar(25)
  profilePic         String?
  kycVerified        Boolean   @default(false)
  kycVerifiedDate    DateTime?
  onboardingComplete Boolean   @default(false)
  createdAt          DateTime  @default(now())
  updatedAt          DateTime  @updatedAt
  version            Int       @default(1)

  user          User           @relation(fields: [userId], references: [id], onDelete: Restrict)
  clientProfile ClientProfile?
  talentProfile TalentProfile?
}

model ClientProfile {
  id        String  @id @default(uuid()) @db.Uuid
  profileId String  @unique @db.Uuid
  profile   Profile @relation(fields: [profileId], references: [id], onDelete: Cascade)
}

model TalentProfile {
  id        String  @id @default(uuid()) @db.Uuid
  profileId String  @unique @db.Uuid
  profile   Profile @relation(fields: [profileId], references: [id], onDelete: Cascade)
  skills    Skill[]
  gigs      Gig[]
}

model Skill {
  id          String   @id @default(uuid()) @db.Uuid
  talentId    String   @db.Uuid
  name        String
  description String
  proficiency Int      // 1..5 (Zod-validated)
  years       Int      // 0|1|3|5|7 (Zod-validated)
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  version     Int      @default(1)

  talent TalentProfile @relation(fields: [talentId], references: [id], onDelete: Cascade)
  @@index([talentId])
}

model Gig {
  id           String    @id @default(uuid()) @db.Uuid
  talentId     String    @db.Uuid
  name         String    @db.VarChar(255)
  description  String
  gigFrontImg  String?
  gigSecondImg String?
  gigThirdImg  String?
  price        Decimal   @db.Decimal(12, 2)
  priceType    PriceType
  isActive     Boolean   @default(true)
  tags         Json?     // string[]
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt
  version      Int       @default(1)

  talent    TalentProfile @relation(fields: [talentId], references: [id], onDelete: Cascade)
  contracts Contract[]
  rooms     ChatRoom[]
  @@index([talentId])
  @@index([isActive])
}

model Contract {
  id        String         @id @default(uuid()) @db.Uuid
  gigId     String         @db.Uuid
  clientId  String?        @db.Uuid   // null until accepted
  status    ContractStatus @default(Propuesta)
  price     Decimal?       @db.Decimal(12, 2)
  priceType PriceType
  createdAt DateTime       @default(now())
  updatedAt DateTime       @updatedAt
  version   Int            @default(1)

  gig       Gig                 @relation(fields: [gigId], references: [id], onDelete: Cascade)
  client    User?               @relation("ContractClient", fields: [clientId], references: [id], onDelete: SetNull)
  review    ContractCrossReview?
  messages  Message[]

  @@index([gigId])
  @@index([status])
  @@index([clientId])
}

model ContractCrossReview {
  id                  String   @id @default(uuid()) @db.Uuid
  contractId          String   @unique @db.Uuid
  clientReview        String?
  clientSatisfaction  Int?     // 1..5
  talentReview        String?
  talentSatisfaction  Int?     // 1..5
  createdAt           DateTime @default(now())
  updatedAt           DateTime @updatedAt
  version             Int      @default(1)

  contract Contract @relation(fields: [contractId], references: [id], onDelete: Cascade)
}

model ChatRoom {
  id           String   @id @default(uuid()) @db.Uuid
  name         String
  gigId        String?  @db.Uuid
  clientUserId String?  @db.Uuid
  isActive     Boolean  @default(true)
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt

  gig         Gig?                 @relation(fields: [gigId], references: [id], onDelete: SetNull)
  clientUser  User?                @relation("ChatRoomClient", fields: [clientUserId], references: [id], onDelete: SetNull)
  participants ChatRoomParticipant[]
  messages    Message[]

  @@index([gigId])
}

model ChatRoomParticipant {
  roomId String @db.Uuid
  userId String @db.Uuid
  room   ChatRoom @relation(fields: [roomId], references: [id], onDelete: Cascade)
  user   User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@id([roomId, userId])
  @@index([userId])
}

model Message {
  id         String   @id @default(uuid()) @db.Uuid
  messageId  String   @unique @db.Uuid        // client dedupe key (default uuid)
  roomId     String   @db.Uuid
  senderId   String   @db.Uuid
  contractId String?  @db.Uuid
  content    String   @db.VarChar(10000)
  attachment String?
  createdAt  DateTime @default(now())

  room     ChatRoom  @relation(fields: [roomId], references: [id], onDelete: Cascade)
  sender   User      @relation("MessageSender", fields: [senderId], references: [id], onDelete: Cascade)
  contract Contract? @relation(fields: [contractId], references: [id], onDelete: SetNull)

  @@index([roomId, createdAt])
  @@index([senderId])
}

model RefreshToken {
  id            String    @id @default(uuid()) @db.Uuid
  tokenHash     String    @unique
  userId        String    @db.Uuid
  familyId      String    @db.Uuid
  expiresAt     DateTime
  rotatedFromId String?
  replacedById  String?
  revokedAt     DateTime?
  createdAt     DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId])
}

model TotpCredential {
  id             String    @id @default(uuid()) @db.Uuid
  userId         String    @unique @db.Uuid
  secretEncrypted String
  confirmed      Boolean   @default(false)
  failedAttempts Int       @default(0)
  lockedUntil    DateTime?
  createdAt      DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
}

model RecoveryCode {
  id        String    @id @default(uuid()) @db.Uuid
  userId    String    @db.Uuid
  codeHash  String
  usedAt    DateTime?
  createdAt DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId])
}

model IdempotencyKey {
  id           String   @id @default(uuid()) @db.Uuid
  keyHash      String   @unique
  userId       String   @db.Uuid
  operation    String              // e.g. contracts.create / chat.message.send
  requestHash  String
  statusCode   Int?
  responseBody String?
  expiresAt    DateTime
  createdAt    DateTime @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId])
}
```

### 2.4 Notes & post-migration SQL
- The GiST index on `User.location` and the unique index on `lower(email)` are expressed in a raw migration (Prisma cannot declare an index on an `Unsupported` column):
  - `CREATE INDEX idx_user_location ON "User" USING GIST (location);`
  - `CREATE UNIQUE INDEX uq_user_email_lower ON "User" (lower(email::text));` (citext provides case-insensitive uniqueness, this is belt-and-braces)
- **Decimal:** `price` is Prisma `Decimal`; the shared serializer emits it as a **string** and the parser accepts string-or-number with ≤2 dp (`> 0`).
- **Anonymous replacement User:** seeded by `prisma db seed` (fixed UUID constant `ANONYMOUS_USER_ID` in `packages/shared`). Post-anonymization, messages + contract `client` that pointed at the deleted user are reassigned here (contract `client` → SetNull, messages → reassign).
- **Message dedupe:** `messageId` is client-supplied (or defaulted) and unique; dedupe by upsert/`findUnique` before insert.

---

## 3. API contract (final, `/v1`)

### 3.1 Conventions recap
- camelCase JSON; no trailing slash; `Authorization: Bearer <access_token>`.
- Single resource → top-level object (with `version`, and `ETag: "v<version>"`).
- Collections → `{ data, meta }`; `meta = { page, pageSize, total, totalPages }` (page-number) or `{ nextCursor }` (chat cursor).
- Errors → `{ error: { code, message, details?, currentVersion?, requestId } }`.
- `If-Match` required on update/delete/accept/location; `Idempotency-Key` on non-idempotent mutations.

### 3.2 Endpoint matrix

| Method | Path | Auth | OCC (`If-Match`) | Idempotency | Notes |
|---|---|:---:|:---:|:---:|---|
| GET | `/v1/health/live` | public | — | — | liveness |
| GET | `/v1/health/ready` | public | — | — | readiness (db+redis) |
| POST | `/v1/auth/register` | public | — | — | 201, tokens + tri-profile tx |
| POST | `/v1/auth/login` | public | — | — | tokens or `{requires2fa,tempToken}` |
| POST | `/v1/auth/refresh` | public | — | — | rotation + grace |
| POST | `/v1/auth/logout` | auth | — | — | revoke (204) |
| GET | `/v1/auth/user` | auth | — | — | |
| POST | `/v1/auth/change-email` | auth | — | — | |
| POST | `/v1/auth/change-password` | auth | — | — | revoke all refresh |
| POST | `/v1/auth/delete-account` | auth | — | — | 204, anonymize |
| PATCH | `/v1/auth/update-location` | auth | ✅ | — | |
| POST | `/v1/auth/totp/setup` | auth | — | — | |
| POST | `/v1/auth/totp/confirm` | auth | — | — | activates |
| POST | `/v1/auth/totp/verify` | public | — | — | completes 2FA login |
| POST | `/v1/auth/totp/disable` | auth | — | — | |
| POST | `/v1/auth/totp/recovery` | auth | — | — | regenerate codes |
| POST | `/v1/media/presign` | auth | — | — | presigned S3 |
| GET | `/v1/profile/retrieve` | auth | — | — | + `gigCount` |
| PATCH | `/v1/profile/update` | auth | ✅ | — | + `gigCount` |
| GET | `/v1/skills/search` | auth | — | — | geo |
| GET | `/v1/skills/list` | auth | — | — | `?talent=` |
| GET | `/v1/skills/retrieve/:skillId` | auth | — | — | |
| POST | `/v1/skills/create` | auth | — | — | |
| PATCH | `/v1/skills/update/:skillId` | auth | ✅ | — | owner |
| DELETE | `/v1/skills/delete/:skillId` | auth | ✅ | — | 204 |
| GET | `/v1/skills/my-skills` | auth | — | — | |
| GET | `/v1/gigs/list` | auth | — | — | `?talent=` |
| GET | `/v1/gigs/retrieve/:gigId` | auth | — | — | + `talentInfo` |
| POST | `/v1/gigs/create` | auth | — | — | |
| PATCH | `/v1/gigs/update/:gigId` | auth | ✅ | — | owner |
| DELETE | `/v1/gigs/delete/:gigId` | auth | ✅ | — | 204 |
| GET | `/v1/gigs/search` | auth | — | — | active only |
| GET | `/v1/gigs/my-gigs` | auth | — | — | `?isActive=` |
| GET | `/v1/contracts/list` | auth | — | — | filters |
| GET | `/v1/contracts/retrieve/:contractId` | auth | — | — | access-controlled |
| POST | `/v1/contracts/create` | auth | — | ✅ | `Propuesta` |
| PATCH | `/v1/contracts/update/:contractId` | auth | ✅ | — | |
| DELETE | `/v1/contracts/delete/:contractId` | auth | ✅ | — | 204 |
| PATCH | `/v1/contracts/accept/:contractId` | auth | ✅ | ✅ | `Propuesta→Activo` |
| GET | `/v1/reviews/list` | auth | — | — | `?gig=` |
| GET | `/v1/reviews/retrieve/:reviewId` | auth | — | — | |
| PATCH | `/v1/reviews/update/:reviewId` | auth | ✅ | — | caller's side only |
| GET | `/v1/reviews/my-reviews` | auth | — | — | |
| GET | `/v1/talents/search` | auth | — | — | geo |
| GET | `/v1/chat/rooms` | auth | — | — | |
| POST | `/v1/chat/rooms/create` | auth | — | ✅ | idempotent per pair |
| GET | `/v1/chat/rooms/:roomId/messages` | auth | — | — | cursor `afterId` |
| POST | `/v1/chat/rooms/:roomId/messages` | auth | — | ✅ | member only |

### 3.3 Response shapes (high value)

- **Auth tokens:** `{ accessToken, refreshToken, user }`.
- **User:** `{ id, username, email, location, isStaff, isActive, createdAt, version }` (never `passwordHash`, `isAnonymous` withheld).
- **Profile:** `{ id, userId, firstName, lastName, birthDate, bio, phoneNumber, documentId, profilePic, kycVerified, kycVerifiedDate, onboardingComplete, gigCount, createdAt, updatedAt, version }`.
- **Gig (retrieve):** `{ id, talentId, name, description, gigFrontImg, gigSecondImg, gigThirdImg, price: "1500.00", priceType, isActive, tags, createdAt, updatedAt, version, talentInfo: { firstName, lastName, bio, profilePic, location } }`.
- **Contract (list item):** base contract fields + `gigName`, `gigFrontImage`, `counterpartyName`, `counterpartyVerified`, `counterpartyProfilePic`, `version`.
- **Message:** `{ id, roomId, contractId, senderId, senderUsername, content, attachment, createdAt }`.

---

## 4. Cross-cutting component design

### 4.1 Config (`packages/config`)
Zod-validated env, fail-fast on boot. Keys: `NODE_ENV`, `PORT`, `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL`, `REFRESH_GRACE_SECONDS`, `TOTP_ISSUER`, `TOTP_ENCRYPTION_KEY`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PRESIGN_TTL`, `CORS_ORIGINS`, `LOG_LEVEL`, `RATE_LIMIT_*`, `IDEMPOTENCY_TTL`, `PAGE_SIZE`. Exposed as a frozen typed object + a `validate()` used in tests.

### 4.2 Errors (`packages/shared/errors`)
- `AppError` base: `{ code, message, status, details?, currentVersion?, requestId }`.
- Subclasses/factories: `BadRequest`, `Unauthorized`, `Forbidden`, `NotFound`, `Conflict`, `PreconditionFailed(currentVersion)`, `PreconditionRequired`, `ValidationError(details)`, `RateLimited`.
- Mappers: Zod → `ValidationError` (flatten field map); Prisma `P2025` (unique/not-found) → `NotFound`/`Conflict`; `P2002` → `Conflict`.
- Central Express error middleware serializes to the standard envelope and logs with `requestId`.

### 4.3 OCC (ETag / If-Match)
- `withVersionGuard(service)` middleware: parse `If-Match` → integer `version`; missing → 428; malformed → 400.
- Writes use Prisma `updateMany({ where: { id, version }, data: { ..., version: { increment: 1 } } })` (or a `$transaction` for multi-table writes). `count === 0` → `PreconditionFailed(serverVersion)` (re-read current row for `currentVersion`).
- Reads attach `ETag: v${version}` and include `version` in the body.
- Contract `accept` combines version check **and** `status: Propuesta` in the same `updateMany` where clause; a non-`Propuesta` current state yields 409.

### 4.4 Idempotency
- Middleware reads `Idempotency-Key` → `keyHash = sha256(key)` scoped by `userId` + `operation`.
- Flow: `findUnique(keyHash)` → hit: compare `requestHash`; equal → replay stored `statusCode`/`responseBody`; different → 409. Miss: execute handler in a TX; persist `{keyHash, operation, requestHash, statusCode, responseBody}` with TTL; return normally. Concurrent same-key requests serialize via a unique constraint on `keyHash` (second insert → reads stored reply).
- Housekeeping: `DELETE ... WHERE expiresAt < now()` on a schedule or lazily.

### 4.5 Media (presign)
- `POST /v1/media/presign` validates `{key?, contentType, scope}` (`scope ∈ {profile, gig, message}`) against an allow-list of content types + max-size.
- Generates a presigned PUT URL (S3 SDK; MinIO-compatible endpoint in dev), scopes key to `<userId>/<scope>/...`, short TTL. Returns `{url, key, headers}`.
- Subsequent resource payloads only accept a `key` (or full URL) that belongs to the authenticated user's key namespace (verified prefix) — prevents key spoofing/reuse.

### 4.6 Geospatial
- `packages/db` helper `searchByDistance({point, distanceMeters, ...})` builds `$queryRaw` with `ST_DWithin(location, ST_SetSRID(ST_MakePoint($lon,$lat),4326)::geography, $meters)` + `ST_Distance` for ordering; returns rows with `distance` annotation.
- Search services: compute `point` from stored location unless both `latitude`+`longitude` provided; default radius 5000 m; talent search appends `isAnonymous = false`.
- Unit `degree→meter` handled by using `geography` casts where possible; coordinates always `[longitude, latitude]`.

---

## 5. Sequence flows

### 5.1 Register
1. Zod-validate → hash password (argon2id).
2. `$transaction`: create `User`; create `Profile`; create `ClientProfile`; create `TalentProfile`.
3. Issue access + refresh; persist refresh hash; return `{accessToken, refreshToken, user}`, 201.
- On any failure → rollback (no orphan profiles).

### 5.2 Login (+ 2FA)
1. Lookup by `email` (citext); verify password (argon2id); check `isActive`.
2. No TOTP → issue tokens.
3. TOTP enabled (confirmed) → issue single-use `tempToken` (JWT, ~5m, `typ: "temp"`) → `{requires2fa: true, tempToken}`.
4. `POST /auth/totp/verify` checks `tempToken`, validates TOTP (or recovery code), resets `failedAttempts`, issues tokens.

### 5.3 Refresh (rotation + grace)
1. Hash incoming refresh → lookup by `tokenHash`.
2. If `revokedAt` set: if within `REFRESH_GRACE_SECONDS` of `createdAt` (or `replacedById` just set), treat as concurrent duplicate — issue a *new* rotation idempotently; else → reuse detected → revoke family (`familyId`), 401.
3. Else: mark old `revokedAt=now()`, `replacedById=newId`; insert new hashed refresh (same `familyId`); return fresh tokens.

### 5.4 TOTP setup/confirm/disable/recovery + anti-bruteforce
- Setup → generate secret (RFC 6238), store **encrypted** (`secretEncrypted`), `confirmed=false`; return `{secret, otpauthUrl}`.
- Confirm → validate one code; `confirmed=true`; generate 8 recovery codes (hashed), return once.
- Disable → verify `password` + valid code; delete credential + codes.
- Recovery → verify `password`; invalidate old codes, issue new.
- **Anti-bruteforce:** on failed verify, `failedAttempts += 1`; ≥ N → `lockedUntil` (exponential backoff); global + per-account rate limits.

### 5.5 Contract accept (concurrency-safe)
1. Auth + membership/ownership derived from token (must be a prospective client; talent cannot accept own gig).
2. `If-Match` parsed.
3. Atomic conditional update:
   `updateMany({ where: { id, version, status: 'Propuesta', clientId: null }, data: { clientId, status: 'Activo', version: { increment: 1 } } })`.
4. `count=0` → distinguish: version mismatch → 412(`currentVersion`); status already non-`Propuesta` → 409.
5. On success, create `ContractCrossReview` (lifecycle signal equivalent), return updated contract.

### 5.6 Chat send (REST + socket)
1. Derive `senderId` from token/socket; verify participant of `roomId`.
2. If `contract` present → verify it belongs to `room.gigId`, else 400/422.
3. Dedupe by `messageId` (`findUnique`); create `Message`; for socket, emit `message:new` to `room:<roomId>` via Redis adapter.

### 5.7 Delete-account (anonymize)
1. Verify password.
2. `$transaction`: set `isAnonymous=true`, null PII (email → `deleted+<id>@anon.local`, password hash invalidated), null location? (retain but excluded), reassign `Message.senderId` → `ANONYMOUS_USER_ID`, `Contract.clientId` → null, retain Profile.
3. 204. Anonymized label surfaces via F-ANON-1.

---

## 6. Socket.IO gateway design

- **Handshake:** `io.use()` verifies `auth.token` (access JWT); rejects on expiry/invalid. Refresh only via REST.
- **Namespaces/rooms:** Socket.IO rooms keyed `room:<roomId>`. `room:join`/`room:leave` verify membership against DB before adding to the socket room.
- **`message:send {messageId, roomId, content, contractId?, attachment?}`** → same validations as §5.6; ack returns the stored `Message` (or the dedupe hit) so the client can reconcile.
- **Fan-out:** `socket.io-redis-adapter` (Redis) so two gateway replicas share rooms/presence; emits `message:new`, `typing:*`, presence to the room.
- **Presence:** track per-room socket membership in Redis; broadcast `presence:<roomId>`.

---

## 7. Error-handling strategy

| Layer | Policy |
|---|---|
| Zod (req/query/path/header) | 422 `VALIDATION_ERROR`, `details` = flattened field map. |
| Malformed JSON | 400 `BAD_REQUEST`. |
| Auth middleware | 401 `UNAUTHORIZED` (missing/bad/expired) / inactive → 401. |
| Ownership/membership | 403 `FORBIDDEN`. |
| Not found | 404 `NOT_FOUND`. |
| OCC | 428 `PRECONDITION_REQUIRED` (missing), 412 `PRECONDITION_FAILED` (mismatch, + `currentVersion`). |
| Domain conflict | 409 `CONFLICT` (illegal transition, idempotency body mismatch, duplicate). |
| Rate limit | 429 `RATE_LIMITED`. |
| Anything else | 500 `INTERNAL_ERROR` (no stack in response; full log server-side). |
| Prisma mapping | `P2002` → 409; `P2025` → 404/409 by context. |

---

## 8. Testing strategy

| Layer | Tool | Scope |
|---|---|---|
| Unit | Vitest | services, Zod schemas, error mapping, OCC/idempotency logic (mock Prisma/Redis/S3). |
| Integration | supertest + testcontainers (PostGIS + Redis) | each `/v1` module: happy path, auth, ownership, filters, pagination envelope, error envelope. |
| Concurrency | supertest + `Promise.all` | `accept` two clients → exactly one 200/one 409 or 412; stale `If-Match` → 412. |
| Gateway | `socket.io-client` | handshake auth, join/send/membership rejection, `messageId` dedupe, 2-replica fan-out via Redis adapter. |
| Geospatial | integration fixtures | distance ordering + `isAnonymous` exclusion + 5 km default. |
| Contract | snapshot/openapi | assert responses match generated OpenAPI (camelCase, envelopes). |

CI: ESLint + `tsc --noEmit` + `prisma generate` + `prisma migrate diff --from-config-datasource --to-config-datasource --exit-code` + format check + tests.

---

## 9. Documentation strategy

- **OpenAPI:** generated from Zod using `@asteasolutions/zod-to-openapi` at build/test time → `docs/openapi.json`. CI fails if not regenerated.
- **ADRs:** `docs/adr/` — 0001 modular monolith + gateway; 0002 JWT+rotating refresh; 0003 OCC via ETag/If-Match; 0004 idempotency + messageId dedupe; 0005 `/v1` + camelCase contract; 0006 Decimal money as string.
- **README:** rewritten to describe the Node stack, `/v1` contract, env vars, `docker compose up`, presign + socket flows.

---

## 10. Version control strategy

- **Repo init:** the workspace is not yet a git repo — initialize with an initial commit containing baseline scaffolding before feature work.
- **Branches:** `main` protected; `feat/<module>` branches; PRs require CI green.
- **Commits:** Angular Conventional Commits (matching README convention).
- **Migrations:** `packages/db/prisma/migrations/*` committed; `prisma migrate deploy` in CI/prod (`migrate` container). Never edit applied migrations.
- **Secrets:** `.env` git-ignored; `.env.example` committed with placeholder values.

---

## 11. Rollout / deployment

- **Local:** `infra/docker-compose.yml` brings up `postgres` (postgis), `redis`, `minio`, `migrate` (one-shot `prisma migrate deploy` then `prisma db seed`), `api`, `gateway`, plus nginx routing `/v1` → api and `/socket.io` → gateway.
- **Healthchecks:** container `HEALTHCHECK` → `GET /v1/health/live`; ECS/EKS readiness → `/v1/health/ready`.
- **Prod:** per-app Dockerfiles; S3 = AWS, Postgres = RDS (PostGIS), Redis = ElastiCache; LB replaces `/api` with `/v1`.
- **Migrations run before deploy; no legacy data migration.**

---

## 12. Failure modes → mitigations

| Failure | Mitigation |
|---|---|
| Token replay | rotation + family revoke (grace-window exception) |
| TOTP brute-force | per-account counter + backoff + rate limit |
| Double accept / concurrent edit | OCC `If-Match` + state predicate |
| Duplicate chat message | `messageId` unique + dedupe ack |
| Retried mutation double-applied | `Idempotency-Key` replay |
| Socket auth expiry | handshake rejection; REST re-auth |
| Message/contract integrity | contract ∈ room.gig validation; room-owner creation rule |
| Partial register | tri-profile transaction |
| Geo search slow at scale | GiST index + `$queryRaw` bounded queries |

---

## 13. Open implementation notes (Deferred to Phase 3)

- Prisma client singleton + strict typing across `packages/db`.
- Redis client abstraction (ioredis) shared by api rate-limit + gateway adapter.
- Rate-limit concrete thresholds and TOTP lockout parameters (depend on OQ-1).
- `tags` JSONB handling (OQ-2), `change-email` re-verification (OQ-3), chat pagination confirmation (OQ-4).