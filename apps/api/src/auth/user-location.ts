import { prisma } from "@pahoy/db";

/**
 * Read a user's stored PostGIS location as `[longitude, latitude]` for API
 * responses (design §3.3). `User.location` is an `Unsupported("geometry")`
 * column, so it is read via raw SQL rather than the typed client.
 */
export async function readUserLocation(userId: string): Promise<[number, number] | null> {
  const [row] = await prisma.$queryRaw<Array<{ lon: number | null; lat: number | null }>>`
    SELECT ST_X("location") AS "lon", ST_Y("location") AS "lat"
    FROM "User" WHERE "id" = ${userId}
  `;
  return row && row.lon !== null && row.lat !== null ? [row.lon, row.lat] : null;
}
