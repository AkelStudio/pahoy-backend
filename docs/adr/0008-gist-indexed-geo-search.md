# ADR 0008 — GiST-indexed geospatial search (bbox prefilter + exact geography)

## Status

Accepted.

## Context

Location lives in a PostGIS `geometry(Point,4326)` column with a GiST index
(`@@index([location], type: Gist)` → `User_location_idx`). The natural way to get
**metre** accuracy is to cast to `geography`:

```sql
ST_DWithin(location::geography, point::geography, meters)
```

But the predicate then applies to a _cast expression_, not the indexed column, so
Postgres cannot use the GiST index — it falls back to a sequential scan. Verified
with `EXPLAIN`: the geography form seq-scans; only the geometry-column form uses
`User_location_idx`.

## Decision

Build distance queries with **both**:

1. an index-assisted bounding-box prefilter on the indexed geometry column
   `location && ST_Envelope(ST_Buffer(point::geography, meters)::geometry)`, and
2. the exact metre filter `ST_DWithin(location::geography, point::geography, meters)`.

`ST_Buffer` computes the envelope in metres on the ellipsoid, so the prefilter is
a **correct superset at any latitude** (a fixed metres→degrees divisor would
under-expand at high latitudes and silently drop rows). Ordering uses
`ST_Distance(location::geography, …)`.

This lives in `packages/db` as the `buildDistanceQuery` helper (design §4.6
`searchByDistance`), used by `/v1/talents/search`.

## Consequences

- Radius searches keep metre accuracy **and** use `User_location_idx`
  (asserted by an `EXPLAIN` integration test).
- Coordinates are always `[longitude, latitude]`; the default radius is 5 km.
- An alternative would be an expression index on `(location)::geography`, which
  Prisma cannot declare in `schema.prisma`; rejected for that reason.
