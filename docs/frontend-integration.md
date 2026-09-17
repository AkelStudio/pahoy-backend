# Front-end integration guide (legacy DRF client → `/v1`)

Audience: an engineer (or agent) updating the **old front-end client** so it talks
to this backend. It documents every breaking change from the legacy contract,
the exact request/response shapes, and a phased migration path.

Sources of truth, in order:

1. `docs/openapi.json` — generated from the runtime Zod schemas (exact shapes).
2. This guide — narrative + migration mapping.
3. `docs/adr/` — why the contract looks the way it does.

Base URL: **`/v1`** (e.g. `http://localhost:4000/v1`, or `http://localhost:8080/v1`
behind the compose nginx). Socket.IO: **`/socket.io`** on the gateway
(`http://localhost:4001`, or `http://localhost:8080/socket.io`).

---

## 1. TL;DR — what breaks vs the legacy client

| Area               | Legacy                                            | Now                                                                       |
| ------------------ | ------------------------------------------------- | ------------------------------------------------------------------------- |
| Path prefix        | `/api/...`                                        | `/v1/...`                                                                 |
| Trailing slash     | required (`/api/gigs/list/`)                      | **none** (`/v1/gigs/list`)                                                |
| Path params        | `{skill_id}`                                      | `:skillId` (camelCase)                                                    |
| Field names        | `snake_case` (`is_active`, `created_at`)          | **`camelCase`** (`isActive`, `createdAt`)                                 |
| Auth header        | `Authorization: Token <token>`                    | **`Authorization: Bearer <accessToken>`**                                 |
| Login response     | `{ token, user }`                                 | `{ accessToken, refreshToken, user }` or `{ requires2fa, tempToken }`     |
| Token endpoints    | `/auth/token/obtain\|refresh\|logout/`            | **removed** → `/auth/login\|refresh\|logout`                              |
| Pagination         | `{ count, next, previous, results }`              | **`{ data, meta: { page, pageSize, total, totalPages } }`**               |
| Chat messages page | page number                                       | **cursor** `{ data, meta: { nextCursor } }` + `?afterId=`                 |
| Errors             | `{ detail }` / `{ field: [..] }`                  | **`{ error: { code, message, details?, currentVersion?, requestId? } }`** |
| Money              | JSON number                                       | **string** (`"1500"`)                                                     |
| Location           | GeoJSON `{ type:"Point", coordinates:[lon,lat] }` | **`[longitude, latitude]` tuple** or `null`                               |
| Enums              | Spanish (`Fijo`, `Activa`)                        | **English** (`Fixed`, `Active`, `Proposal`, …)                            |
| Concurrency        | none                                              | **`ETag` + `If-Match`** (428/400/412)                                     |
| Idempotency        | none                                              | **`Idempotency-Key`** on key mutations                                    |
| Media upload       | multipart                                         | **presigned PUT** (`/media/presign`)                                      |
| 2FA                | —                                                 | **TOTP** flow (`requires2fa` → `/totp/verify`)                            |
| Realtime           | —                                                 | **Socket.IO** gateway (messages/typing/presence)                          |

Two response-shape removals to plan for:

- **`ChatRoom`** is now minimal (`id, name, gigId, clientUserId, isActive,
createdAt, updatedAt`). `participants`, `participant_names`, `last_message`
  are gone — use presence events / separate calls.
- **`Contract`** no longer returns `client_username`/`talent_username`. The
  enriched _list item_ returns `counterpartyName`, `counterpartyVerified`,
  `counterpartyProfilePic` instead.

---

## 2. HTTP client essentials

Every JSON request:

```http
Content-Type: application/json
Authorization: Bearer <accessToken>      # when authenticated
```

Writes that mutate a versioned aggregate additionally send `If-Match`; retryable
creates send `Idempotency-Key`. (Sections 6 and 7.)

### Error envelope

```json
{
  "error": {
    "code": "PRECONDITION_FAILED",
    "message": "Version mismatch",
    "details": { "email": ["must be a valid email address"] },
    "currentVersion": 4,
    "requestId": "3fa7febe-…"
  }
}
```

| Status | `code`                  | Meaning / client action                                                    |
| ------ | ----------------------- | -------------------------------------------------------------------------- |
| 400    | `BAD_REQUEST`           | Malformed request/JSON. Fix the payload.                                   |
| 401    | `UNAUTHORIZED`          | No/expired token. Refresh; if refresh fails, log out.                      |
| 403    | `FORBIDDEN`             | Authenticated but not allowed (ownership/participant).                     |
| 404    | `NOT_FOUND`             | Missing resource **or** malformed id.                                      |
| 409    | `CONFLICT`              | Domain conflict: illegal transition, idempotency body mismatch, duplicate. |
| 412    | `PRECONDITION_FAILED`   | Stale `If-Match`. Re-read (`currentVersion`), then retry.                  |
| 422    | `VALIDATION_ERROR`      | `details` is a `{ field: [messages] }` map.                                |
| 428    | `PRECONDITION_REQUIRED` | `If-Match` missing on a write. Send it.                                    |
| 429    | `RATE_LIMITED`          | Back off (auth/TOTP).                                                      |

`requestId` should be surfaced in bug reports.

---

## 3. Authentication

### 3.1 Register

`POST /v1/auth/register` → **201**

```json
// request
{ "username": "johndoe", "email": "joe@example.com",
  "password": "password123", "passwordConfirm": "password123" }
// response
{ "accessToken": "eyJ…", "refreshToken": "opaque-48-bytes",
  "user": { "id": "uuid", "username": "johndoe", "email": "joe@example.com",
            "location": null, "isStaff": false, "isActive": true,
            "createdAt": "2026-09-15T00:00:00.000Z", "version": 1 } }
```

Rules: password 8–128 chars with a letter and a digit; email is
case-insensitive-normalised; username has no whitespace.

### 3.2 Login (and the 2FA interrupt)

`POST /v1/auth/login` `{ email, password }`

- No 2FA → **200** `{ accessToken, refreshToken, user }`
- 2FA enabled → **200** `{ "requires2fa": true, "tempToken": "<jwt 5m>" }`

When you get `requires2fa`, collect a 6-digit code (or a recovery code) and call:

`POST /v1/auth/totp/verify` → **200** `{ accessToken, refreshToken, user }`

```json
{ "tempToken": "<from login>", "code": "123456" }
// or
{ "tempToken": "<from login>", "recoveryCode": "AAAA-BBBB-CCCC" }
```

`tempToken` is single-use and short-lived; it is **not** a valid `Bearer` token.

### 3.3 Refresh (rotation) — important

`POST /v1/auth/refresh` `{ refreshToken }` → **200**

```json
{ "accessToken": "eyJ…", "refreshToken": "a-new-opaque-token", "user": { … } }
```

- **Store the returned `refreshToken`** — the presented one is rotated away.
- Concurrent refreshes from multiple tabs are tolerated within
  `REFRESH_GRACE_SECONDS` (30 s).
- Re-presenting a rotated token **after** the grace window revokes the whole
  session family → subsequent refreshes return **401**. Treat that as
  "session ended": clear tokens and route to login.

### 3.4 Logout

`POST /v1/auth/logout` `{ refreshToken }` → **204**. The token is revoked
permanently; then clear local tokens.

### 3.5 Current user & account management

| Method | Path                       | Notes                                                                                      |
| ------ | -------------------------- | ------------------------------------------------------------------------------------------ |
| GET    | `/v1/auth/user`            | current `User`                                                                             |
| POST   | `/v1/auth/change-email`    | `{ password, newEmail, newEmailConfirm }` → `User` (409 if taken)                          |
| POST   | `/v1/auth/change-password` | `{ currentPassword, newPassword, newPasswordConfirm }` → **204**; revokes **all** sessions |
| POST   | `/v1/auth/delete-account`  | `{ password }` → **204** (account anonymised)                                              |
| PATCH  | `/v1/auth/update-location` | `{ latitude, longitude }` + `If-Match` → `User` + `ETag`                                   |
| POST   | `/v1/auth/totp/setup`      | → `{ secret, otpauthUrl }`                                                                 |
| POST   | `/v1/auth/totp/confirm`    | `{ code }` → `{ recoveryCodes: [...] }` (shown once)                                       |
| POST   | `/v1/auth/totp/disable`    | `{ password, code }`                                                                       |
| POST   | `/v1/auth/totp/recovery`   | `{ password }` → new `{ recoveryCodes }`                                                   |

> After `change-password` the client must log in again (every refresh token is
> revoked).

### 3.6 Reference client wrapper (auto-refresh)

```ts
let accessToken: string | null = null;
let refreshToken: string | null = null;
let refreshing: Promise<void> | null = null;

const BASE = "http://localhost:4000/v1";

async function refreshAccess(): Promise<void> {
  if (!refreshToken) throw new Error("no session");
  // de-duplicate concurrent refreshes
  refreshing ??= (async () => {
    const res = await fetch(`${BASE}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken }),
    });
    if (!res.ok) {
      accessToken = refreshToken = null;
      throw new Error("session ended");
    }
    const data = await res.json();
    accessToken = data.accessToken;
    refreshToken = data.refreshToken; // rotation → always update
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

export async function api(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  const res = await fetch(`${BASE}${path}`, { ...init, headers });
  if (res.status === 401 && retry && refreshToken) {
    await refreshAccess();
    return api(path, init, false);
  }
  return res;
}
```

---

## 4. Collections, pagination, and envelopes

Lists return the envelope:

```json
{ "data": [ … ],
  "meta": { "page": 1, "pageSize": 20, "total": 43, "totalPages": 3 } }
```

Query params: `?page=1&pageSize=20` (pageSize is clamped to 100, default 20).

Chat **messages** use a cursor instead:

```json
{ "data": [ … ], "meta": { "nextCursor": "message-uuid-or-null" } }
```

Poll/scroll with `GET /v1/chat/rooms/:roomId/messages?afterId=<nextCursor>&pageSize=20`;
`nextCursor: null` means you have reached the oldest message.

Error and success shapes never mix: `{ data, meta }` **or** `{ error }`.

---

## 5. Field & type mapping (legacy → now)

| Legacy field                                           | Now                                                                              | Notes                                        |
| ------------------------------------------------------ | -------------------------------------------------------------------------------- | -------------------------------------------- |
| `is_active` / `is_staff` / `created_at` / `updated_at` | `isActive` / `isStaff` / `createdAt` / `updatedAt`                               | camelCase                                    |
| `price_type`                                           | `priceType`                                                                      | values `"Fixed"` \| `"Hourly"`               |
| `price` (number)                                       | `price` (**string**)                                                             | `"1500"`; parse with a decimal lib if needed |
| `gig_front_img` / `gig_secong_img` / `gig_third_img`   | `gigFrontImg` / `gigSecondImg` / `gigThirdImg`                                   | legacy typo fixed                            |
| `talent` (uuid)                                        | `talentId`                                                                       |                                              |
| `gig` (uuid)                                           | `gigId`                                                                          | on contract/message/room                     |
| `client` (uuid)                                        | `clientId`                                                                       | on contract                                  |
| `sender` (uuid)                                        | `senderId`                                                                       | on message                                   |
| `room` (uuid)                                          | `roomId`                                                                         | on message                                   |
| `timestamp`                                            | `createdAt`                                                                      | message                                      |
| `location` (GeoJSON)                                   | `location: [lon, lat] \| null`                                                   | `[longitude, latitude]`                      |
| `status` enum `Propuesta/Activo/…`                     | `Proposal/Active/Concluded/Confirmed/Dispute/Canceled`                           | English                                      |
| contract `client_username` / `talent_username`         | list item `counterpartyName` (+`counterpartyVerified`, `counterpartyProfilePic`) | retrieval returns the plain contract         |
| `participants` / `participant_names` / `last_message`  | **removed** from `ChatRoom`                                                      | use `presence:update` / fetch messages       |

`User` is returned **without** `passwordHash` and **without** `isAnonymous`
(internal flag). `User` adds `version` (for `/auth/update-location` OCC).

---

## 6. Optimistic concurrency (`ETag` / `If-Match`)

Versioned aggregates: **Profile, Skill, Gig, Contract, Review, User location**.

1. On read, keep `body.version` (and/or the `ETag: v<n>` response header).
2. On write, send `If-Match: <version>` (the raw number, `v3`, or the quoted ETag).
3. Handle responses:
   - `428` → you forgot `If-Match`
   - `412` → someone else changed it; `error.currentVersion` tells you the new
     version — re-fetch, re-apply the user's edit, retry.
   - `200` → the body contains the **new** version; update your local copy.

```ts
async function updateProfile(patch: object, version: number) {
  const res = await api("/profile/update", {
    method: "PATCH",
    headers: { "If-Match": String(version) },
    body: JSON.stringify(patch),
  });
  if (res.status === 412) {
    const { error } = await res.json();
    return { conflict: true, currentVersion: error.currentVersion };
  }
  return { profile: await res.json() };
}
```

Contract `accept` is additionally guarded by a **state predicate**: two clients
accepting the same proposal concurrently → exactly one `200`, the other `409`/`412`.
Disable the button until the first call resolves, and refetch on conflict.

---

## 7. Idempotency (`Idempotency-Key`)

Required use (strongly recommended) on:
`POST /contracts/create`, `PATCH /contracts/accept/:id`,
`POST /chat/rooms/create`, `POST /chat/rooms/:id/messages`.

Generate a fresh UUID per logical action, reuse it only when retrying:

```ts
async function createContract(gigId: string) {
  const key = crypto.randomUUID(); // per user action
  const send = () =>
    api("/contracts/create", {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: JSON.stringify({ gig: gigId }),
    });
  try {
    return await send();
  } catch {
    return await send();
  } // safe retry: replays
}
```

- Same key + same body ⇒ the original response is replayed (no duplicate).
- Same key + different body ⇒ **409**.

**Chat messages** also accept a client `messageId` (UUID) in the body; a repeated
`messageId` returns the stored message (`200`) instead of inserting a duplicate.
Use it for at-least-once send logic.

---

## 8. Media upload (presigned)

Legacy used `multipart/form-data`. Now:

1. `POST /v1/media/presign` `{ contentType, scope, size }` where
   `scope ∈ { "profile" | "gig" | "message" }` and `size` is the **exact byte
   length** of the object you are about to upload → **200**
   ```json
   {
     "url": "https://…",
     "key": "<userId>/<scope>/<uuid>.png",
     "headers": { "content-type": "image/png", "…": "…" }
   }
   ```
2. `PUT` the file bytes **directly to `url`** with exactly the returned
   `headers` (no `Authorization`). The `url` is signed with your declared
   `Content-Length`, so a body of a different size is rejected with **403**.
3. Send the returned **`key`** in the resource payload (e.g. `profilePic`,
   `gigFrontImg`, message `attachment`).

Allowed types: `image/jpeg|png|webp|gif`, `application/pdf`, `video/mp4`,
`text/plain` (disallowed → **422**). Server-generated keys are always scoped to
your user namespace; do not invent keys.

`size` is required and must not exceed the per-type cap (**10 MiB** for images
and documents, **50 MiB** for video); a larger `size` is rejected with **422**
`VALIDATION_ERROR` (`details.size`).

> **Presign host:** the `url` is signed for the backend's **public** S3 endpoint
> (`S3_PUBLIC_ENDPOINT`), which may differ from the API host — e.g. in local
> compose the API is on `http://localhost:8080` while presigned URLs point at
> `http://localhost:9000` (MinIO). Just `PUT` to the returned `url` as-is; never
> rewrite its host, or the signature will not match.

### Displaying uploaded media

`key` is an **S3 object key**, not a URL — never prepend your own origin or the
S3 host. The API serves reads itself (ADR 0011):

```
GET  {API_BASE}/v1/media/{key}      e.g. /v1/media/<userId>/profile/<file>.jpg
→    302 Location: <short-lived presigned URL>   (follow redirects)
```

```tsx
// profile & gig images are public marketplace content — plain <img> works
<img src={`${API_BASE}/v1/media/${profilePic}`} alt="" />
```

| Scope            | Auth on read        | Client note                                                                          |
| ---------------- | ------------------- | ------------------------------------------------------------------------------------ |
| `profile`, `gig` | none                | `<img src="…">` works directly                                                       |
| `message`        | **Bearer required** | chat attachments are private — fetch with your `api()` wrapper (then use a blob URL) |

Notes:

- Do **not** build image URLs as `/<key>` or `http://minio:9000/<key>` — the
  first hits your dev server (SPA fallback), the second is **403** (private bucket).
- If your app proxies `/v1` (Vite/nginx), a relative `/v1/media/<key>` also works.
- Expiring URLs are re-signed on every request, so always link to the API route,
  not to a previously returned presigned URL.

---

## 9. Domain endpoints quick reference

All require `Bearer` auth unless noted.

**Profile**

- `GET /v1/profile/retrieve` → Profile + `gigCount`, `version`, `ETag`
- `PATCH /v1/profile/update` (+`If-Match`) → Profile. First update must include
  `firstName`, `lastName`, `birthDate` (`YYYY-MM-DD`), `documentId` (onboarding).

**Skills**

- `GET /v1/skills/search?latitude=&longitude=&radiusMeters=&text=&proficiency=` (geo)
- `GET /v1/skills/list?talent=<talentId>`
- `GET /v1/skills/retrieve/:skillId`
- `POST /v1/skills/create` `{ name, description?, proficiency 1-5, years ∈ {0,1,3,5,7} }`
- `PATCH /v1/skills/update/:skillId` (+`If-Match`)
- `DELETE /v1/skills/delete/:skillId` (+`If-Match`) → 204
- `GET /v1/skills/my-skills`

**Gigs**

- `GET /v1/gigs/list?talent=<talentId>`
- `GET /v1/gigs/retrieve/:gigId` → gig + `talentInfo` (`location: [lon,lat]`)
- `POST /v1/gigs/create` `{ name, description, price, priceType, currency, tags?, … }`
  (`currency` is required: `"USD" | "VES" | "PEN"`; the list is served by
  `GET /v1/currencies`)
- `PATCH /v1/gigs/update/:gigId` (+`If-Match`)
- `DELETE /v1/gigs/delete/:gigId` (+`If-Match`) → 204
- `GET /v1/gigs/search?latitude=&longitude=&radiusMeters=&text=` (active only)
- `GET /v1/gigs/my-gigs?isActive=true|false`

**Contracts**

- `GET /v1/contracts/list?status=&minPrice=&maxPrice=&minCreatedAt=&maxCreatedAt=&minUpdatedAt=&maxUpdatedAt=`
  → enriched items (`gigName`, `gigFrontImage`, `counterpartyName`,
  `counterpartyVerified`, `counterpartyProfilePic`)
- `GET /v1/contracts/retrieve/:contractId` (access-controlled)
- `POST /v1/contracts/create` `{ gig, price?, priceType? }` (+`Idempotency-Key`)
- `PATCH /v1/contracts/update/:contractId` `{ status?, price?, priceType? }` (+`If-Match`)
- `DELETE /v1/contracts/delete/:contractId` (+`If-Match`) → 204
- `PATCH /v1/contracts/accept/:contractId` (+`If-Match`, +`Idempotency-Key`) → `Active`

**Reviews** (records are created by the contract lifecycle; there is no create route)

- `GET /v1/reviews/list?gig=<gigId>`
- `GET /v1/reviews/retrieve/:reviewId`
- `PATCH /v1/reviews/update/:reviewId` (+`If-Match`) — **only your side**: the
  client may write `clientReview`/`clientSatisfaction`; the talent may write
  `talentReview`/`talentSatisfaction`; writing the other side → **403**
- `GET /v1/reviews/my-reviews?contractId=&minClientSatisfaction=&minTalentSatisfaction=`

**Talents**

- `GET /v1/talents/search?latitude=&longitude=&radiusMeters=&page=&pageSize=`
  → non-anonymous talents, distance-ordered, with `distanceMeters`, `skills`, `gigCount`

**Chat (REST)**

- `GET /v1/chat/rooms`
- `POST /v1/chat/rooms/create` `{ gig }` (+`Idempotency-Key`) — one room per
  Gig+client pair; repeat ⇒ `200` with the same room; a talent cannot create a
  room for their own gig (**403**)
- `GET /v1/chat/rooms/:roomId/messages?afterId=&pageSize=` (cursor)
- `POST /v1/chat/rooms/:roomId/messages` `{ content, contract?, attachment?, messageId? }`
  (+`Idempotency-Key`) — `contract` must belong to the room's gig (**422**)

**Media**

- `POST /v1/media/presign` `{ contentType, scope }` → presigned PUT (`{ url, key, headers }`)
- `GET /v1/media/:userId/:scope/:filename` → **302** to a short-lived presigned GET
  (`profile`/`gig` need no auth; `message` requires `Bearer`) — see §8

**Health** (no auth): `GET /v1/health/live`, `GET /v1/health/ready`

---

## 10. Realtime (Socket.IO)

Connect to the **gateway** (not the API) with the **access token**:

```ts
import { io } from "socket.io-client";
const socket = io("http://localhost:4001", {
  auth: { token: accessToken }, // required; invalid/expired → connect_error
  transports: ["websocket"],
});
socket.on("connect_error", () => {
  /* refresh over REST, then reconnect */
});
```

Handshake rejects: missing token, invalid/expired token, and `temp` 2FA tokens.
Refresh only over REST, then reconnect.

**Events (client → server, with ack callback):**

| Event          | Payload                                                    | Ack                                          |
| -------------- | ---------------------------------------------------------- | -------------------------------------------- |
| `room:join`    | `{ roomId }`                                               | `{ ok: true, room }` / `{ ok:false, error }` |
| `room:leave`   | `{ roomId }`                                               | `{ ok: true }`                               |
| `message:send` | `{ messageId, roomId, content, contractId?, attachment? }` | `{ ok, replayed, message }`                  |
| `typing:start` | `{ roomId }`                                               | `{ ok }`                                     |
| `typing:stop`  | `{ roomId }`                                               | `{ ok }`                                     |

`message:send` uses the **same validations as REST** (participant-only, content
1–10000, `contractId` must belong to the room's gig, `messageId` dedupe). Ack
`error` values: `bad_request`, `unauthorized`, `forbidden`, `not_found`,
`conflict`, `validation_error`, `internal_error`.

**Events (server → client):**

| Event                          | Payload                                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `message:new`                  | the stored `Message` (`id, roomId, contractId, senderId, senderUsername, content, attachment, createdAt`) |
| `typing:start` / `typing:stop` | `{ roomId, userId }` (sender excluded)                                                                    |
| `presence:update`              | `{ roomId, users: string[] }` (broadcast on join/leave/disconnect)                                        |

```ts
socket.emit("room:join", { roomId }, (ack) => {
  if (!ack.ok) showError(ack.error);
});
socket.on("message:new", (m) => appendMessage(m));
socket.emit("message:send", { messageId: crypto.randomUUID(), roomId, content }, (ack) => {
  if (ack.ok) replaceOptimistic(ack.message);
});
```

Note: REST and socket sends share the same store — a message sent over REST also
fans out as `message:new` to room members.

---

## 11. Suggested migration path

Do it in phases so the app stays shippable:

1. **Transport layer** — introduce the `api()` wrapper (Section 3.6): base `/v1`,
   `Bearer`, JSON, error-envelope parsing, single-flight refresh. Keep old call
   sites failing loudly against `/api/*` so nothing silently half-works.
2. **Auth** — switch login/register/logout to `/v1/auth/*`, adopt
   `{accessToken, refreshToken}`, handle `requires2fa`, remove all
   `/auth/token/*` usage. (This unblocks everything else.)
3. **Reads** — migrate list/detail calls: drop trailing slashes, rename params
   (`{skill_id}` → `:skillId`), consume `{data, meta}` and `[lon,lat]` location.
4. **Writes** — add `If-Match` from the read `version`; handle 412/428; add
   `Idempotency-Key` on the four endpoints; convert money to strings.
5. **Media** — replace multipart uploads with presign → PUT → send `key`; render images via `${API_BASE}/v1/media/<key>`.
6. **Realtime** — add the Socket.IO client for messages/typing/presence; retire
   any polling.
7. **Cleanup** — remove legacy `snake_case` ↔ `camelCase` adapters, Spanish enum
   maps, and DRF pagination handling.

### Migration checklist

- [ ] Base URL `/v1`; no trailing slashes; `:camelCase` path params
- [ ] `Authorization: Bearer`; refresh rotates and is persisted; 401 → logout
- [ ] `requires2fa` → `/auth/totp/verify` (code or recovery code)
- [ ] Lists read `{ data, meta }`; chat uses `afterId`/`nextCursor`
- [ ] Errors read `error.code`/`error.details`/`error.currentVersion`
- [ ] All fields camelCase; `location` is `[lon, lat]`
- [ ] Enums English (`Proposal/Active/…`, `Fixed/Hourly`)
- [ ] Money treated as string
- [ ] Writes send `If-Match`; 412 re-fetches; 428 fixed
- [ ] Retryable mutations send `Idempotency-Key`; messages send `messageId`
- [ ] Media: presign → PUT → send `key`; read via `/v1/media/<key>` (not `/<key>` or `minio:9000`)
- [ ] Socket.IO auth + events (`room:join`, `message:send`, `typing:*`, `presence:update`)
- [ ] `ChatRoom` no longer carries participants/last_message
- [ ] Contract list uses `counterparty*` fields
