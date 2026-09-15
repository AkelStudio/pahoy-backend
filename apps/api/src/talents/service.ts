import { prisma, buildDistanceQuery } from "@pahoy/db";
import { ValidationError } from "@pahoy/shared";
import { buildPageResult, normalizePage, type PageResult } from "@pahoy/shared/pagination";

export interface TalentSearchItem {
  id: string;
  firstName: string | null;
  lastName: string | null;
  bio: string | null;
  profilePic: string | null;
  location: [number, number] | null;
  distanceMeters: number | null;
  skills: Array<{
    id: string;
    talentId: string;
    name: string;
    description: string;
    proficiency: number;
    years: number;
    createdAt: string;
    updatedAt: string;
    version: number;
  }>;
  gigCount: number;
}

interface TalentRow {
  id: string;
  firstName: string | null;
  lastName: string | null;
  bio: string | null;
  profilePic: string | null;
  lon: number | null;
  lat: number | null;
  distanceMeters: number | string;
}

/**
 * F-TAL-1: search non-anonymous TalentProfiles by location, distance-ordered
 * (design §4.6). Center point = explicit lat/lon else the caller's stored
 * location; 5 km default radius.
 */
export async function searchTalents(
  callerUserId: string,
  input: {
    latitude?: number;
    longitude?: number;
    radiusMeters?: number;
    page?: number;
    pageSize?: number;
  },
): Promise<PageResult<TalentSearchItem>> {
  let lon = input.longitude;
  let lat = input.latitude;

  if (lon === undefined || lat === undefined) {
    const [callerRow] = await prisma.$queryRaw<Array<{ lon: number | null; lat: number | null }>>`
      SELECT ST_X("location") AS "lon", ST_Y("location") AS "lat"
      FROM "User" WHERE id = ${callerUserId}
    `;
    if (callerRow && callerRow.lon !== null && callerRow.lat !== null) {
      lon = callerRow.lon;
      lat = callerRow.lat;
    }
  }
  if (lon === undefined || lat === undefined) {
    throw new ValidationError({ location: ["latitude/longitude required (none set yet)"] });
  }

  const { page, pageSize, offset } = normalizePage({ page: input.page, pageSize: input.pageSize });

  const { sql, params, countSql, countParams } = buildDistanceQuery(
    {
      select: `t.id, p."firstName", p."lastName", p."bio", p."profilePic",
               ST_X(u.location) AS "lon", ST_Y(u.location) AS "lat"`,
      from: `"TalentProfile" t
             JOIN "Profile" p ON p.id = t."profileId"
             JOIN "User" u ON u.id = p."userId"`,
      where: [`u."isAnonymous" = false`, `u."isActive" = true`],
      locationExpr: "u.location",
      point: { longitude: lon, latitude: lat },
      distanceMeters: input.radiusMeters,
    },
    { limit: pageSize, offset },
  );

  const rows = await prisma.$queryRawUnsafe<Array<TalentRow>>(sql, ...params);
  const countRows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(countSql, ...countParams);
  const total = countRows[0]?.n ?? 0;

  const talentIds = rows.map((r) => r.id);
  const skills = talentIds.length
    ? await prisma.skill.findMany({ where: { talentId: { in: talentIds } }, orderBy: { createdAt: "asc" } })
    : [];
  const gigGroups = talentIds.length
    ? await prisma.gig.groupBy({
        by: ["talentId"],
        where: { talentId: { in: talentIds } },
        _count: { _all: true },
      })
    : [];
  const gigCountByTalent = new Map(gigGroups.map((g) => [g.talentId, g._count._all]));

  const data: TalentSearchItem[] = rows.map((r) => ({
    id: r.id,
    firstName: r.firstName,
    lastName: r.lastName,
    bio: r.bio,
    profilePic: r.profilePic,
    location: r.lon !== null && r.lat !== null ? [r.lon, r.lat] : null,
    distanceMeters: r.distanceMeters === null ? null : Number(r.distanceMeters),
    skills: skills
      .filter((s) => s.talentId === r.id)
      .map((s) => ({
        id: s.id,
        talentId: s.talentId,
        name: s.name,
        description: s.description,
        proficiency: s.proficiency,
        years: s.years,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
        version: s.version,
      })),
    gigCount: gigCountByTalent.get(r.id) ?? 0,
  }));

  return buildPageResult(data, total, page, pageSize);
}
