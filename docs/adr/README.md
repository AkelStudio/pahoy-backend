# Architecture Decision Records

Short, immutable records of the decisions that shape this backend. Each file
states the context, the decision, and its consequences.

| ADR                                            | Decision                                                  |
| ---------------------------------------------- | --------------------------------------------------------- |
| [0001](0001-modular-monolith.md)               | Modular monolith API + separate Socket.IO gateway         |
| [0002](0002-jwt-refresh-rotation.md)           | JWT access tokens + rotating refresh with reuse detection |
| [0003](0003-optimistic-concurrency-control.md) | OCC via `ETag` / `If-Match`                               |
| [0004](0004-idempotency-keys.md)               | `Idempotency-Key` for mutating requests                   |
| [0005](0005-js-idiomatic-v1-contract.md)       | JS-idiomatic `/v1` contract (DRF compatibility dropped)   |
| [0006](0006-decimal-as-string.md)              | Money as `Decimal(12,2)` serialized to a string           |
| [0007](0007-deferred-migrations.md)            | Migrations generated once, at T27                         |
| [0008](0008-gist-indexed-geo-search.md)        | GiST-indexed geospatial search (bbox + geography)         |
| [0009](0009-public-presign-endpoint.md)        | Separate public endpoint for presigned S3 URLs            |
| [0010](0010-auth-response-field-hygiene.md)    | Auth responses expose only client-facing token fields     |
| [0011](0011-media-read-path.md)                | Media read path: API route with presigned GET redirect    |
