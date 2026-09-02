# PaHoy Backend — Node.js Refactor — Requirements

Feature: `pahoy-refactor`
Status: Draft (Phase 1 — awaiting approval)
Source of truth: `pahoy-refactor-plan.md`, `api-spec.json` (business semantics), `README.md`, `README-UPDATE.md`.

---

## 1. Overview

Greenfield rewrite of the PaHoy Django/DRF backend into a **TypeScript modular monolith (REST API)** plus a **Socket.IO realtime gateway**, on Node.js 24 with Prisma + PostgreSQL/PostGIS, adding TOTP 2FA, Socket.IO chat, presigned-S3 uploads, and Docker local dev. The system is a location-aware freelancing marketplace: users discover nearby Talents, Skills, and Gigs; authenticated users manage profiles and marketplace activity.

This document defines **what** must be built. It deliberately **drops DRF compatibility** in favor of an idiomatic TypeScript/Node contract (camelCase JSON, `/v1` prefix, no trailing slashes, `Bearer` JWT, standard error/pagination envelopes) while preserving the **business semantics** of the current contract. It also adds **Optimistic Concurrency Control (OCC)** (§4.0, §5.14) plus the improvements approved at review (§1.1).

`api-spec.json` and `README-UPDATE.md` remain the reference for *behavior* (routes, filters, access rules, domain enums); the serialization/HTTP shape defined here supersedes their DRF-style `snake_case`/`{count,next,previous,results}`/`{detail}` forms.

### 1.1 Approved improvements (folded into this spec)
1. ETag/`If-Match` symmetry for OCC versioning.
2. Idempotency keys for non-idempotent mutations (`Idempotency-Key` header; `messageId` dedupe for chat).
3. Refresh-token reuse grace window to avoid false family revocation on concurrent refresh.
4. `/v1` API version prefix (replaces the dropped `/api/`).
5. Split health endpoints: liveness (`/health/live`) vs readiness (`/health/ready`).
6. OpenAPI generated from Zod schemas (single source of truth).
7. Explicit pagination rule: page-number for lists, cursor for chat streams.
8. Index strategy (GiST geo, unique lower(email), hot-path composites).
9. Money handling: fixed-scale decimal, string-serialized.
10. Consistent anonymized display policy across all PII surfaces.
11. TOTP anti-bruteforce (per-account attempt counter + lockout).

---

## 2. Goals & non-goals

### Goals (G)
- **G1** Reimplement all 8 REST API groups (+ health) under `/v1` with a clean, JS-idiomatic contract (camelCase, standard envelopes) that preserves current business behavior.
- **G2** Replace DRF `Token`/session auth with JWT access + rotating refresh tokens, revocable from Postgres (`Authorization: Bearer <access_token>`).
- **G3** Add optional per-user TOTP 2FA with recovery codes and 2-step login.
- **G4** Deliver realtime chat over Socket.IO with server-derived sender identity, message dedupe, and enforced membership/contract rules.
- **G5** Replace multipart binary uploads with presigned S3 upload + URL/key in JSON payloads.
- **G6** Preserve exact geospatial search semantics (ST_DWithin/ST_Distance ordering, anonymous exclusion, 5 km default radius).
- **G7** Preserve exact business rules: contract access-control query, chat room creation/membership rules, deletion-anonymization semantics.
- **G8** Provide Docker-based local dev and containerized production targets (ECS/EKS), with CI.
- **G9** Enforce optimistic concurrency control (ETag/`If-Match`) on all mutable aggregates.
- **G10** Generated OpenAPI from Zod; no hand-maintained contract drift.

### Non-goals (out of scope)
- Blog / Knowledge / Support / Billing / Payment APIs (models only if cheap).
- Elastic Beanstalk, VPC/IAM/terraform, frontend.
- Migration of legacy data (greenfield; no data migration).
- KYC public routes, review *creation* route (re-enabled only when lifecycle is finalized — see §8).
- Maintaining DRF serializer/session/trailing-slash compatibility.

---

## 3. Actors

| Actor | Description |
|---|---|
| Anonymous visitor | Hits public endpoints only (`/v1/health/*`, register, login, refresh, TOTP verify). |
| Authenticated User | Bearer JWT; owns a `Profile`, `ClientProfile`, and `TalentProfile` (both roles). |
| Talent (role) | Owns `Skill`s and `Gig`s; is counterparty in contracts; discovered via search. |
| Client (role) | Creates contract proposals, accepts them, participates in chat rooms. |
| Gateway client | Socket.IO client authenticating via JWT handshake. |

---

## 4. API conventions & cross-cutting non-functional requirements

### 4.0 API conventions (JS-idiomatic)

- **Version prefix:** all REST routes live under **`/v1`** (e.g., `POST /v1/auth/register`). Socket.IO is separate (gateway namespace), not `/v1`.
- **JSON casing:** all request/response keys use **camelCase** (Prisma-native). No snake_case serialization layer. Multi-word *URL path* segments remain lowercase-hyphenated (`/my-skills`, `/my-gigs`, `/change-email`, `/delete-account`, `/update-location`).
- **Language of model naming:** all **enum values and schema properties are English** — `ContractStatus { Proposal, Active, Concluded, Confirmed, Dispute, Canceled }`, `PriceType { Fixed, Hourly }`.
- **Trailing slashes:** canonical routes have **no trailing slash**. A trailing-slash variant returns 404.
- **Auth scheme:** `Authorization: Bearer <access_token>`.
- **Success responses:** single resources returned at the top level; collections use `{ data, meta }`.
- **Token shape:** `{ accessToken, refreshToken, user }`; 2FA-interrupt login returns `{ requires2fa: true, tempToken }`.
- **OCC versioning:** read responses that carry a `version` also emit **`ETag: "v<version>"`**; writes present the base version via **`If-Match: "<version>"`** (or a full prior ETag). Missing → 428; mismatch → 412 (see §5.14).
- **Idempotency:** non-idempotent mutations accept an **`Idempotency-Key`** request header (opaque string, client-generated). Replays with the same key + same body return the stored original response instead of re-executing (see §4.1).

### NFR-1 Validation
All request bodies, query strings, path params, and headers are validated with shared **Zod** schemas (which are also the source for generated OpenAPI). Semantic validation failures → **422**; malformed JSON → **400**.

### NFR-2 Error semantics
One envelope for all errors:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable summary",
    "details": { "email": ["must be a valid email"] },
    "requestId": "<uuid>"
  }
}
```

- `details` present for validation errors; `currentVersion` present for 412; otherwise omitted.
- `requestId` correlates with the pino request log.

| HTTP | `code` | When |
|---|---:|---|
| 400 | `BAD_REQUEST` | Malformed JSON / unreadable body. |
| 401 | `UNAUTHORIZED` | Missing/invalid/expired token or bad credentials. |
| 403 | `FORBIDDEN` | Authenticated but not allowed (ownership/membership). |
| 404 | `NOT_FOUND` | Resource missing (incl. unknown `/v1` route or trailing-slash route). |
| 409 | `CONFLICT` | Domain conflict (already-accepted proposal, illegal state transition, idempotency-key body mismatch). |
| 412 | `PRECONDITION_FAILED` | OCC `If-Match` version mismatch. |
| 422 | `VALIDATION_ERROR` | Zod validation failure. |
| 428 | `PRECONDITION_REQUIRED` | Mutation missing required `If-Match`. |
| 429 | `RATE_LIMITED` | Rate limit exceeded. |
| 500 | `INTERNAL_ERROR` | Unhandled; no stack/internals leaked. |

### NFR-3 Pagination & response conventions
- **Rule:** finite/dataset collections use **page-number** pagination; append-only streams (chat messages) use **cursor** pagination.
- **Page-number:** `{ "data": [...], "meta": { "page": 1, "pageSize": 20, "total": 123, "totalPages": 7 } }`. Default page size **20**.
- **Cursor (chat messages):** `{ "data": [...], "meta": { "nextCursor": "<opaque cursor | null>" } }`, newest-first, keyed on `afterId`.
- Which endpoints use which is fixed in Phase 2 and documented in the generated OpenAPI.

### NFR-4 Authentication & authorization
- All `/v1` routes require `Authorization: Bearer <access_token>` unless marked **Public**.
- Sender/owner identity is always derived server-side from the token, never from client-supplied IDs.

### NFR-5 Security
- argon2id password hashing; access token ~15m; refresh token ~7d, stored **hashed** (sha256) in Postgres, rotatable, revocable.
- Refresh rotation with a **reuse-grace window** (§5.2 F-AUTH-4).
- TOTP secret encrypted at rest; recovery codes hashed, shown once; **anti-bruteforce** (§5.3 F-TOTP-6).
- helmet, allow-listed CORS, express-rate-limit (aggressive on login/TOTP/refresh/register; per-IP **and** per-account).
- Opaque UUID PKs; structured logging (pino) + request id; redact tokens/passwords/PII.
- Zod-validated env, fail-fast (`packages/config`).

### NFR-6 Geospatial semantics
- User location stored as PostGIS `Point` (SRID 4326); GeoJSON coordinate order **`[longitude, latitude]`**.
- Search uses stored `User.location` unless **both** `latitude` and `longitude` are supplied (they override).
- Default search radius **5 km**; results ordered by computed distance.
- Talent search excludes users with `isAnonymous == true`.

### NFR-7 Realtime
- Multi-instance fan-out via Redis `socket.io-redis-adapter`; pub/sub reserved for future cross-service notifications.
- Socket writes are **at-least-once** end-to-end; the server dedupes by client `messageId` (§5.13 F-CHAT-5).
- Gateway and API share the DB + Redis directly (no HTTP calls between them in v1).

### NFR-8 Observability
- pino structured logs + request id; HTTP logs redact tokens/passwords/PII.
- `requestId` propagated into error envelopes and socket/message contexts where feasible.

### NFR-9 Money
- `price` stored as **`Decimal(12,2)`** (Prisma `Decimal`, `@db.Decimal(12,2)`), serialized as a **string** in JSON (e.g., `"1500.00"`), validated `> 0`, at most 2 decimal places. No JS `number` for money.

### NFR-10 Indexing
Defined in Phase 2 but required: GiST index on `User.location`; unique index on `lower(User.email)` (and/or `citext`); composite indexes on hot paths (`Skill.talentId`, `Gig.talentId`, `Gig.isActive`, `Contract.gigId`, `Contract.status`, `Message(roomId, id desc)`, `ChatRoomParticipant(roomId, userId)`); unique `RefreshToken.tokenHash`; unique `Message.messageId` (dedupe).

### NFR-11 OpenAPI
OpenAPI (`docs/openapi.json`) is **generated** from the Zod schemas + route metadata (`zod-to-openapi`), not hand-maintained. CI verifies the generated file is up to date.

---

## 5. Functional requirements

Requirements are numbered `F-<group>-<n>`. Acceptance criteria (`AC`) are testable. All routes are under `/v1` and use camelCase JSON.

### 5.1 Health
- **F-HLTH-1** `GET /v1/health/live` *(public)* → `{ status: "ok" }`. Liveness only; no dependency checks.
- **F-HLTH-2** `GET /v1/health/ready` *(public)* → `{ status: "ok" | "degraded", db: "up"|"down", redis: "up"|"down" }`. Readiness checks DB + Redis.
  - AC: readiness returns 200 when healthy, 503 with degraded body when a dependency is down.

### 5.2 Auth & sessions
- **F-AUTH-1** `POST /v1/auth/register` *(public)* `{username, email, password, passwordConfirm}` → `{ accessToken, refreshToken, user }`. Creates `User` + `Profile` + `ClientProfile` + `TalentProfile` atomically.
  - AC: no orphan profiles on partial failure; username no whitespace; email unique (case-insensitive); 201.
- **F-AUTH-2** `POST /v1/auth/login` *(public)* `{email, password}` → `{ accessToken, refreshToken, user }` (no 2FA) **or** `{ requires2fa: true, tempToken }` (2FA enabled).
  - AC: invalid credentials → 401; inactive account → 401.
- **F-AUTH-3** JWT issuance: access (~15m) signed with `JWT_SECRET`; refresh (~7d) stored hashed in Postgres.
- **F-AUTH-4** `POST /v1/auth/refresh` *(public)* `{refreshToken}` → rotated `{ accessToken, refreshToken, user }`.
  - AC: old refresh revoked on rotation; **reuse-grace window** — a concurrent/retried refresh using the just-superseded token within a short window (~30s) succeeds and rotates (idempotent) instead of revoking the family; genuine reuse *after* the window revokes the entire family.
- **F-AUTH-5** `POST /v1/auth/logout` `{refreshToken}` → revoke (204).
- **F-AUTH-6** `GET /v1/auth/user` → the authenticated `User`.
- **F-AUTH-7** `POST /v1/auth/change-email` `{password, newEmail, newEmailConfirm}` → verify password, update email; unique + confirmation match.
- **F-AUTH-8** `POST /v1/auth/change-password` `{currentPassword, newPassword, newPasswordConfirm}` → verify current, update hash; revoke all refresh tokens.
- **F-AUTH-9** `POST /v1/auth/delete-account` `{password}` → 204; **anonymize** (soft-delete): set `isAnonymous`, null PII, reassign Messages to a reserved anonymous replacement User, retain Profile. Never cascade-hard-delete users with messages/reviews.
- **F-AUTH-10** `PATCH /v1/auth/update-location` `{latitude, longitude}` → update `User.location`; returns `User`; requires `If-Match`.
- **F-AUTH-11** Token endpoints `token/obtain`, `token/refresh`, `token/logout` are **removed**.

### 5.3 TOTP 2FA
- **F-TOTP-1** `POST /v1/auth/totp/setup` → `{secret, otpauthUrl}` (no partial state until confirmed).
- **F-TOTP-2** `POST /v1/auth/totp/confirm` `{code}` → verify before activating; returns `{recoveryCodes: [...]}` (shown once, hashed at rest).
- **F-TOTP-3** `POST /v1/auth/totp/verify` *(public)* `{tempToken, code}` (or `{recoveryCode}`) → completes 2-step login, issues tokens.
  - AC: `tempToken` single-use, short-lived (~5m); recovery code marked used on consumption.
- **F-TOTP-4** `POST /v1/auth/totp/disable` `{password, code}` → verify password + valid code, disable 2FA.
- **F-TOTP-5** `POST /v1/auth/totp/recovery` `{password}` → regenerate codes (invalidates old set).
- **F-TOTP-6** **Anti-bruteforce:** per-account failed-TOTP counter; escalating backoff/lockout after repeated wrong codes (e.g., exponential delay or lock after N failures), independent of global rate limits.

### 5.4 Media
- **F-MEDIA-1** `POST /v1/media/presign` `{key?, contentType, scope}` → `{url, key, headers}`.
  - AC: scoped to authenticated user; short TTL; size/type allow-list; key ownership enforced on subsequent use.

### 5.5 Profiles
- **F-PROF-1** `GET /v1/profile/retrieve` → authenticated `Profile` (with `version` + `ETag`), including `gigCount`.
- **F-PROF-2** `PATCH /v1/profile/update` partial update (+ optional image via presigned URL/key). Response includes `gigCount` + new `version`. Requires `If-Match`.
  - AC: image is URL/key (not multipart); first update requires `firstName`/`lastName`/`birthDate`/`documentId` for onboarding.

### 5.6 Skills
- **F-SKILL-1** `GET /v1/skills/search` — location + optional text/proficiency search (geospatial).
- **F-SKILL-2** `GET /v1/skills/list?talent=<uuid>` — list skills for a talent (page-number).
- **F-SKILL-3** `GET /v1/skills/retrieve/:skillId` — retrieve.
- **F-SKILL-4** `POST /v1/skills/create` — create a skill for the authenticated `TalentProfile` (`proficiency` 1–5, `years` ∈ {0,1,3,5,7}).
- **F-SKILL-5** `PATCH /v1/skills/update/:skillId` — update an owned skill (owner-only); requires `If-Match`.
- **F-SKILL-6** `DELETE /v1/skills/delete/:skillId` — delete an owned skill (204); requires `If-Match`.
- **F-SKILL-7** `GET /v1/skills/my-skills` — list the authenticated user's skills.

### 5.7 Gigs
- **F-GIG-1** `GET /v1/gigs/list?talent=<uuid>` — list gigs for a talent.
- **F-GIG-2** `GET /v1/gigs/retrieve/:gigId` — retrieve gig + `talentInfo` (`firstName`, `lastName`, `bio`, `profilePic`, `location`).
- **F-GIG-3** `POST /v1/gigs/create` — create a gig (`name`, `description` required; `price` string > 0 per NFR-9; `priceType`; `tags`; `isActive` default true; images via presigned keys).
- **F-GIG-4** `PATCH /v1/gigs/update/:gigId` — update an owned gig; requires `If-Match`.
- **F-GIG-5** `DELETE /v1/gigs/delete/:gigId` — delete an owned gig (204); requires `If-Match`.
- **F-GIG-6** `GET /v1/gigs/search` — search **active** gigs by location + text.
- **F-GIG-7** `GET /v1/gigs/my-gigs` — own gigs; optional `isActive=true|false`.

### 5.8 Contracts
- **F-CTR-1** `GET /v1/contracts/list` — contracts for the user; filters `status`, `minPrice`, `maxPrice`, `minCreatedAt`, `maxCreatedAt`, `minUpdatedAt`, `maxUpdatedAt`. Enriched: `gigName`, `gigFrontImage`, `counterpartyName`, `counterpartyVerified`, `counterpartyProfilePic`.
- **F-CTR-2** `GET /v1/contracts/retrieve/:contractId` — retrieve (access-controlled).
- **F-CTR-3** `POST /v1/contracts/create` `{gig, price?, priceType?}` — create a `Proposal`; price defaults from the Gig. Accepts `Idempotency-Key`.
- **F-CTR-4** `PATCH /v1/contracts/update/:contractId` — update status or price; requires `If-Match`.
- **F-CTR-5** `DELETE /v1/contracts/delete/:contractId` — delete (204); requires `If-Match`.
- **F-CTR-6** `PATCH /v1/contracts/accept/:contractId` — assign current user as client, `Proposal → Active`; requires `If-Match`; accepts `Idempotency-Key`.
  - AC: only one client accepts a given proposal (OCC + state predicate, §5.14); a talent cannot accept their own gig's contract as client.
- **F-CTR-7** Status machine: `Proposal → Active → Concluded` (plus `Confirmed`, `Dispute`, `Canceled`). Invalid transitions → 409.

**Access control (contracts):** list/retrieve/delete allowed if the user is (1) the assigned `client`, (2) the gig's talent, or (3) a participant in a `ChatRoom` associated with the contract's gig.

### 5.9 Reviews
- **F-REV-1** `GET /v1/reviews/list?gig=<uuid>` — reviews for a gig (page-number).
- **F-REV-2** `GET /v1/reviews/retrieve/:reviewId` — retrieve.
- **F-REV-3** `PATCH /v1/reviews/update/:reviewId` — update the caller's client **or** talent portion only (`clientReview`, `clientSatisfaction` 1–5, `talentReview`, `talentSatisfaction` 1–5); requires `If-Match`.
- **F-REV-4** `GET /v1/reviews/my-reviews` — reviews involving the user; filters `contractId`, `minClientSatisfaction`, `minTalentSatisfaction`.
- **F-REV-5** Review creation route out of scope; records created by the contract lifecycle.

### 5.10 Talents
- **F-TAL-1** `GET /v1/talents/search` — search non-anonymous `TalentProfile`s by location, ordered by distance (page-number).

### 5.11 Anonymous display policy
- **F-ANON-1** Wherever identity surfaces (`senderUsername`, `counterpartyName`, review names, room `participantNames`), the reserved anonymous replacement user renders as a fixed label (e.g., `"Deactivated user"`) and a placeholder avatar, consistently across chat, contracts, and reviews — not just in talent search.

### 5.12 Idempotency (cross-cutting)
- **F-IDEM-1** Mutating endpoints that are not naturally idempotent (`POST /v1/contracts/create`, `PATCH /v1/contracts/accept`, `POST /v1/chat/rooms/create`, `POST /v1/chat/rooms/:roomId/messages`) accept `Idempotency-Key`.
- **F-IDEM-2** Replay with the same key + identical payload returns the original stored response (no re-execution). Same key + different payload → 409. Keys expire after TTL (~24h).

### 5.13 Chat (REST + Socket.IO)
- **F-CHAT-1** `GET /v1/chat/rooms` — rooms for the user (page-number).
- **F-CHAT-2** `POST /v1/chat/rooms/create` `{gig}` — create or retrieve the single room per Gig+client pair; accepts `Idempotency-Key`.
  - AC: idempotent per pair (repeat → existing room, 200); talent cannot create a room for their own gig; requester stored as `clientUser`; new room contains requester + gig owner.
- **F-CHAT-3** `GET /v1/chat/rooms/:roomId/messages` — messages via `afterId` cursor, newest first, participants only.
- **F-CHAT-4** `POST /v1/chat/rooms/:roomId/messages` `{content, contract?, attachment?}` — send; sender server-derived; participant-only; accepts `Idempotency-Key`.
  - AC: `contract` must belong to the room's gig; `attachment` presigned URL/key; `content` 1–10000; deleting a contract nulls the relation.
- **F-CHAT-5** Socket.IO gateway events:
  - Client → server: `room:join {roomId}`, `room:leave {roomId}`, `message:send {messageId, roomId, content, contractId?, attachment?}`, `typing:start`, `typing:stop`.
  - Server → client: `message:new {message}`, presence per room.
  - AC: JWT verified in handshake; membership + contract rules identical to REST; `room:<id>` scoping; **`messageId` dedupe** — a repeated `messageId` is not re-delivered (unique index + acknowledged response).

### 5.14 Optimistic Concurrency Control (cross-cutting)

**Motivation:** concurrent edits/claims on shared aggregates (contract `accept` from two clients, simultaneous profile/gig/skill edits, review updates) must not be silently lost.

- **F-OCC-1** Mutable aggregate resources carry a monotonically increasing integer **`version`** (starts at 1, increments by 1 per successful write). Exposed in responses and via **`ETag: "v<version>"`** on reads.
- **F-OCC-2** Every state-mutating operation on an existing resource (**update/delete/accept** for `Profile`, `Skill`, `Gig`, `Contract`, `Review`; `PATCH /v1/auth/update-location` on `User`) must present the base version via **`If-Match: "<version>"`**.
  - Missing `If-Match` → **428**; malformed → 400; mismatch → **412** with `currentVersion` in the error envelope.
- **F-OCC-3** Writes are conditional and atomic: `WHERE id = ? AND version = ?` with `version = version + 1` in one statement/transaction; zero rows → 412.
- **F-OCC-4** Contract state transitions also use a **state predicate** (`WHERE status = 'Proposal'`) so `accept` is exactly-once under concurrency (`Proposal → Active`); a second accept → 409/412, never a double assignment.
- **F-OCC-5** Reads never conflict; updates/deletes on already-deleted resources → 404.
- **F-OCC-6** Scope = all mutable aggregates: `Profile`, `Skill`, `Gig`, `Contract` (incl. `accept`), `Review`, `User` (location). `Message`s are append-only (no OCC); `ChatRoom` participant changes are server-managed only.

---

## 6. Data requirements (summary)

Detail in Phase 2 (`design.md`). Invariants (camelCase Prisma fields):

- UUID PKs; `createdAt`/`updatedAt` on all; **`version Int @default(1)`** on all mutable aggregates.
- Enums: `ContractStatus { Proposal, Active, Concluded, Confirmed, Dispute, Canceled }`; `PriceType { Fixed, Hourly }`; `Proficiency { 1..5 }`; `YearsExperience { 0,1,3,5,7 }`.
- `User.email` case-insensitive unique (`citext` + unique lower() index).
- Refresh tokens: `tokenHash` (unique), `userId`, `expiresAt`, `rotatedFromId`, `revokedAt`, `familyId`, plus rotation metadata for the reuse-grace window.
- TOTP: `TotpCredential` (`secret` encrypted, `confirmed`, `failedAttempts` counter), `RecoveryCode` (`codeHash`, `usedAt`).
- Gig images: correct legacy typo `gig_secong_img` → **`gigSecondImg`**.
- `price` → `Decimal(12,2)`, string-serialized (§NFR-9).
- Idempotency: `IdempotencyKey` table (key hash, scoped to user + operation, request digest, response digest, `expiresAt`).
- Anonymous replacement: a reserved, system-owned `User` record with fixed UUID used as the message/identity holder post-anonymization.
- PostGIS via `Unsupported("geometry(Point,4326)")` + `$queryRaw` `ST_DWithin`/`ST_Distance`; GiST index.

---

## 7. Edge cases

1. Two clients accept the same `Proposal` concurrently → exactly one succeeds (§5.14).
2. Two authors update the same aggregate concurrently → stale write → 412 with `currentVersion`.
3. Stale read + retry: client re-fetches `version`/`ETag`, re-applies, resends `If-Match`.
4. Concurrent `/v1/auth/refresh` with the same token → grace window prevents false family revocation (§5.2).
5. Refresh reuse *after* grace window → revoke family.
6. TOTP brute-force → per-account counter + lockout/backoff (§5.3).
7. Double message send (network retry) → `messageId` dedupe prevents duplicates (§5.13).
8. Idempotency replays → same key+body returns stored response; key+different-body → 409.
9. Socket auth expiry mid-session → gateway rejects; client re-auths via `/v1/auth/refresh`.
10. Message referencing a contract outside the room's gig → rejected; contract deleted → relation nulled.
11. Talent creating a room for their own gig → 403.
12. Deleting a user who owns messages/reviews → soft-anonymize, reassign messages to the anonymous replacement, retain Profile, exclude from searches; anonymized display label applies everywhere (§5.11).
13. Missing/partial `latitude`/`longitude` in search → fall back to stored location; both supplied → override.
14. Presign key reuse/spoofing → ownership validated at presign + storage layer.
15. Money: reject `price <= 0` or >2 dp; serialize as string (§NFR-9).
16. Trailing-slash or non-`/v1` route → 404 (strict).

---

## 8. Decisions, assumptions & open questions

### Confirmed decisions
- **D1** OCC transport = `ETag` on reads / `If-Match` on writes (missing → 428, mismatch → 412).
- **D2** OCC scope = all mutable aggregates (Profile, Skill, Gig, Contract, Review, User location).
- **D3** camelCase JSON; `/v1` prefix; no trailing slash; `Bearer` auth.
- **D4** Standard error envelope (`{ error: { code, message, details?, currentVersion?, requestId } }`) with 400/401/403/404/409/412/422/428/429/500.
- **D5** Collections use `{ data, meta }`; page-number for lists, cursor for chat streams.
- **D6** Legacy typo `gig_secong_img` → `gigSecondImg`.
- **D7** Idempotency via `Idempotency-Key` (REST) + `messageId` (socket).
- **D8** Refresh reuse-grace window (~30s) to tolerate concurrent refresh.
- **D9** Health split into `live`/`ready`.
- **D10** OpenAPI generated from Zod.
- **D11** Money as `Decimal(12,2)`, string-serialized.
- **D12** Per-account TOTP anti-bruteforce counter + backoff.
- **D13** Anonymous display policy = "Deactivated user" + placeholder avatar across all surfaces.

### Assumptions (to confirm)
- **A1** Chat messages use `afterId` cursor pagination.
- **A2** `change-email` does not send verification email (no email infra yet) — flagging.
- **A3** `tags` stored as `jsonb` array of strings.

### Open questions (non-blocking, carried from plan §14)
- **OQ-1** Exact JWT lifetimes (default 15m/7d) and rate-limit thresholds — confirm.
- **OQ-2** `tags` storage type (jsonb array vs string).
- **OQ-3** `change-email` re-verification/email sending.
- **OQ-4** Chat message pagination: confirm cursor (`afterId`) vs page-number.

---

## 9. Acceptance criteria (done when…)

1. All 8 REST groups + health + auth/TOTP/media endpoints, under `/v1`, pass contract tests for camelCase responses, no trailing slash, `ETag`/`If-Match`, idempotency, and the standard error/pagination envelopes, with business rules matching `api-spec.json`.
2. Geospatial search returns distance-ordered results and excludes anonymous profiles (5 km default); GiST index verified.
3. TOTP 2-step login + recovery-code fallback + anti-bruteforce verified end-to-end.
4. Socket.IO membership/contract constraints + `messageId` dedupe enforced; Redis adapter fan-out works with 2 gateway replicas.
5. OCC: concurrent `accept` yields exactly one winner; stale `If-Match` → 412 with `currentVersion`; missing → 428.
6. Idempotency: repeated key+body returns original response; key+different body → 409.
7. Refresh rotation + reuse-grace + reuse-detection verified; logout revokes.
8. `docker compose up` yields a working local stack (register → create gig → contract → chat over sockets).
9. OpenAPI generated from Zod; CI checks it's up to date; money serialized as string decimals.