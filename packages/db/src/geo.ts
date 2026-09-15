/**
 * Geospatial search helper (design §4.6). Builds distance-ordered PostGIS
 * queries using `geography` semantics: `ST_DWithin` for the radius filter and
 * `ST_Distance` for ordering. Coordinates are always `[longitude, latitude]`.
 *
 * Pure (no Prisma import) so it can be unit-tested and reused by any service;
 * the caller executes `sql`/`countSql` via `$queryRawUnsafe`.
 */

export const DEFAULT_RADIUS_METERS = 5000;

export interface GeoPoint {
  longitude: number;
  latitude: number;
}

export interface DistanceSearchSpec {
  /** SELECT list (aliases must come from `from`). A `distanceMeters` column is appended. */
  select: string;
  /** FROM + JOIN clauses, e.g. `"TalentProfile" t JOIN "Profile" p ON p.id = t."profileId"`. */
  from: string;
  /** Extra WHERE predicates using `$N` placeholders (appended after point+radius). */
  where?: string[];
  /** Values for `where` placeholders, in order. */
  whereParams?: unknown[];
  /** Location column expression, e.g. `u.location`. */
  locationExpr: string;
  point: GeoPoint;
  distanceMeters?: number;
  /** Secondary ORDER BY expression (distance ASC is always primary). */
  orderBy?: string;
}

export interface BuiltDistanceQuery {
  sql: string;
  params: unknown[];
  countSql: string;
  countParams: unknown[];
}

/**
 * Build the data + count queries for a distance search. Placeholders:
 * `$1` longitude, `$2` latitude, `$3` radius, then `whereParams`, then
 * `LIMIT`/`OFFSET` (data query only).
 *
 * The predicate pairs a GiST-index-assisted bounding-box prefilter (`&&` with a
 * meter-derived envelope) with the exact `geography` distance filter, so the
 * `USING GIST (location)` index is used while distances stay meter-accurate.
 */
export function buildDistanceQuery(
  spec: DistanceSearchSpec,
  page: { limit: number; offset: number },
): BuiltDistanceQuery {
  const radius = spec.distanceMeters ?? DEFAULT_RADIUS_METERS;
  const pointGeom = "ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326)";
  const pointGeog = `${pointGeom}::geography`;
  const loc = `(${spec.locationExpr})::geography`;

  const extra = spec.where && spec.where.length > 0 ? ` AND ${spec.where.join(" AND ")}` : "";
  // `&&` bbox prefilter (index-assisted) + exact geography radius filter (meters).
  const baseWhere =
    `(${spec.locationExpr}) && ST_Envelope(ST_Buffer(${pointGeog}, $3::float8)::geometry)` +
    ` AND ST_DWithin(${loc}, ${pointGeog}, $3::float8)${extra}`;

  const sharedParams: unknown[] = [
    spec.point.longitude,
    spec.point.latitude,
    radius,
    ...(spec.whereParams ?? []),
  ];

  const distanceExpr = `ST_Distance(${loc}, ${pointGeog})`;
  const secondary = spec.orderBy ? `, ${spec.orderBy}` : "";
  const limitIdx = sharedParams.length + 1;
  const offsetIdx = sharedParams.length + 2;

  const sql = `SELECT ${spec.select}, ${distanceExpr} AS "distanceMeters"
               FROM ${spec.from}
               WHERE ${baseWhere}
               ORDER BY ${distanceExpr} ASC${secondary}
               LIMIT $${limitIdx} OFFSET $${offsetIdx}`;

  const countSql = `SELECT COUNT(*)::int AS n FROM ${spec.from} WHERE ${baseWhere}`;

  return {
    sql,
    params: [...sharedParams, page.limit, page.offset],
    countSql,
    countParams: sharedParams,
  };
}
