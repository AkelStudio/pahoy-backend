# ADR 0009 — Separate public endpoint for presigned S3 URLs

## Status

Accepted.

## Context

Presigned URLs embed the endpoint they were signed for (the `Host` is part of the
signature). In Docker Compose the API reaches MinIO over the internal network at
`http://minio:9000`, but a browser or mobile client outside that network cannot
resolve `minio`. Signing with the internal endpoint therefore produces URLs that
work server-side and fail for the actual uploader.

This is the classic S3 "internal SDK endpoint vs public presign endpoint" split.

## Decision

- Add `S3_PUBLIC_ENDPOINT` (optional) to `@pahoy/config`; it **falls back to
  `S3_ENDPOINT`** when unset, so local/CI behaviour is unchanged.
- The media presigner builds its S3 client from `S3_PUBLIC_ENDPOINT`, so the
  signed `Host` is the client-reachable address.
- Server-side S3 operations (e.g. the bucket-bootstrap script) keep using the
  internal `S3_ENDPOINT`.
- Compose sets both: `S3_ENDPOINT=http://minio:9000` (server → MinIO) and
  `S3_PUBLIC_ENDPOINT=http://localhost:9000` (client → MinIO host port).

## Consequences

- Presigned PUT/GET URLs are usable by browsers/mobile; the API can still talk to
  S3 over the private network.
- Deployments behind an ingress/CDN set `S3_PUBLIC_ENDPOINT` to the externally
  routed S3 host (e.g. `https://files.example.com`).
- `forcePathStyle` is derived from the presign endpoint, so AWS endpoints
  (`*.amazonaws.com`) use virtual-host style while MinIO uses path-style.
