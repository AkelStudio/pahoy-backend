# ADR 0011 — Media read path: API route with presigned GET redirect

## Status

Accepted.

## Context

The original design defined only media **upload** (`POST /v1/media/presign` →
presigned PUT, design §4.5 / `F-MEDIA-1`) and said resource payloads accept "a
`key` (or full URL)". Nothing defined how a client turns a stored key into a
fetchable image, and the bucket is **private** by default:

| Probe (dev MinIO)            | Result                         |
| ---------------------------- | ------------------------------ |
| `getBucketPolicy`            | `NoSuchBucketPolicy` (private) |
| anonymous `GET /pahoy/<key>` | **403**                        |
| presigned `GET`              | **200**                        |

Result: uploads succeeded but images could not be displayed. A front-end
requesting `<its-own-origin>/<key>` got the SPA fallback (`index.html`), and even
the correct S3 base would have returned 403.

## Decision

Add a read route to the API:

```
GET /v1/media/:userId/:scope/:filename  →  302 Location: <presigned GET URL>
```

- The key shape is validated **before** any auth rule
  (`<userUuid>/<profile|gig|message>/<safe-filename>`), so malformed keys are a
  uniform **404** — no shape oracle, and the API cannot act as an open proxy to
  arbitrary bucket keys.
- **Access model:**
  - `profile` and `gig` objects are marketplace content → readable **without**
    authentication (so a plain `<img src>` works).
  - `message` attachments are private → an `Authorization: Bearer` token is
    required (a participant check belongs to the chat module).
- Keys remain unguessable: `<userUuid>/<uuid-filename>` (a caller cannot
  enumerate objects without knowing both UUIDs).
- The redirect target is signed for `S3_PUBLIC_ENDPOINT` (ADR 0009) with
  `S3_PRESIGN_TTL`, so URLs are short-lived and re-derived on every API hit.

## Alternatives considered

- **Public-read bucket + `MEDIA_BASE_URL`**: least code, but makes every object
  (including private chat attachments) publicly reachable and pushes URL
  construction into every client.
- **Explicit presign-GET endpoint** (`GET /v1/media/url?key=`): keeps the bucket
  private, but costs a round-trip per image and expiring URLs complicate caching.

## Consequences

- Clients use one stable URL — `${API}/v1/media/<key>` — with no S3/bucket
  knowledge and no CORS concerns; the bucket stays private.
- **Deviation from the approved design** (a new endpoint). Recorded here; the
  generated OpenAPI contract documents it.
- Image responses are a 302, so CDN/browser caching of the _redirect_ is not
  configured; each render re-resolves the URL. Acceptable for current volumes; a
  `Cache-Control` policy on the redirect is a possible follow-up.
- If reads should be fully private, drop `PUBLIC_READ_SCOPES` to an empty set and
  clients must send the token (fetch + blob URL instead of `<img src>`).
