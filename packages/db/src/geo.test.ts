import { describe, expect, it } from "vitest";
import { buildDistanceQuery, DEFAULT_RADIUS_METERS } from "./geo.js";

describe("buildDistanceQuery", () => {
  const baseSpec = {
    select: `t.id, p."firstName"`,
    from: `"TalentProfile" t JOIN "Profile" p ON p.id = t."profileId"`,
    locationExpr: "u.location",
    point: { longitude: -99.1332, latitude: 19.4326 },
  };

  it("defaults the radius to 5 km", () => {
    const built = buildDistanceQuery(baseSpec, { limit: 20, offset: 0 });
    expect(DEFAULT_RADIUS_METERS).toBe(5000);
    expect(built.params[2]).toBe(5000);
  });

  it("orders by ST_Distance on geography", () => {
    const built = buildDistanceQuery(baseSpec, { limit: 20, offset: 0 });
    expect(built.sql).toContain("ST_DWithin((u.location)::geography");
    expect(built.sql).toContain("ST_Distance((u.location)::geography");
    expect(built.sql).toContain('AS "distanceMeters"');
    expect(built.sql).toMatch(/ORDER BY ST_Distance.* ASC/);
  });

  it("includes a GiST-index-assisted bounding-box prefilter", () => {
    const built = buildDistanceQuery(baseSpec, { limit: 20, offset: 0 });
    // `&&` on the geometry column is what lets the GiST index be used.
    expect(built.sql).toContain("(u.location) && ST_Envelope(ST_Buffer(");
    expect(built.countSql).toContain("(u.location) && ST_Envelope(ST_Buffer(");
  });

  it("places LIMIT/OFFSET as the last two placeholders after where params", () => {
    const built = buildDistanceQuery(
      { ...baseSpec, where: [`u."isAnonymous" = false`, `t."someColumn" = $4`], whereParams: ["x"] },
      { limit: 10, offset: 30 },
    );
    // $1 lon, $2 lat, $3 radius, $4 where param, $5 limit, $6 offset
    expect(built.sql).toContain("LIMIT $5 OFFSET $6");
    expect(built.params).toEqual([-99.1332, 19.4326, 5000, "x", 10, 30]);
  });

  it("count query uses the shared params (no limit/offset)", () => {
    const built = buildDistanceQuery(
      { ...baseSpec, where: [`u."isAnonymous" = false`] },
      { limit: 10, offset: 30 },
    );
    expect(built.countSql).toContain("SELECT COUNT(*)::int AS n");
    expect(built.countSql).not.toContain("LIMIT");
    expect(built.countParams).toEqual([-99.1332, 19.4326, 5000]);
  });

  it("honors an explicit radius and secondary order", () => {
    const built = buildDistanceQuery(
      { ...baseSpec, distanceMeters: 250, orderBy: 'g."createdAt" DESC' },
      { limit: 5, offset: 0 },
    );
    expect(built.params[2]).toBe(250);
    expect(built.sql).toContain("ORDER BY ST_Distance((u.location)::geography, ST_SetSRID");
    expect(built.sql).toContain(', g."createdAt" DESC');
  });
});
