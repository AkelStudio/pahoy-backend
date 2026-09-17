import { prisma } from "@pahoy/db";
import { NotFound, Forbidden, PreconditionFailed, ValidationError } from "@pahoy/shared";
import { buildPageResult, normalizePage, type PageResult } from "@pahoy/shared/pagination";
import type { GigCreateRequest, GigUpdateRequest } from "@pahoy/shared/schemas";

export interface GigResponse {
  id: string;
  talentId: string;
  name: string;
  description: string;
  gigFrontImg: string | null;
  gigSecondImg: string | null;
  gigThirdImg: string | null;
  price: string; // Decimal serialized as string (NFR-9)
  priceType: "Fixed" | "Hourly";
  currency: "USD" | "VES" | "PEN";
  isActive: boolean;
  tags: string[] | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface TalentInfo {
  firstName: string | null;
  lastName: string | null;
  bio: string | null;
  profilePic: string | null;
  location: [number, number] | null;
}

export interface GigRetrieveResponse extends GigResponse {
  talentInfo: TalentInfo;
}

type GigRow = {
  id: string;
  talentId: string;
  name: string;
  description: string;
  gigFrontImg: string | null;
  gigSecondImg: string | null;
  gigThirdImg: string | null;
  price: { toString(): string } | string;
  priceType: "Fixed" | "Hourly";
  currency: "USD" | "VES" | "PEN";
  isActive: boolean;
  tags: unknown;
  createdAt: Date;
  updatedAt: Date;
  version: number;
};

async function requireTalentProfile(userId: string): Promise<{ id: string }> {
  const profile = await prisma.profile.findUnique({
    where: { userId },
    select: { talentProfile: { select: { id: true } } },
  });
  const talent = profile?.talentProfile;
  if (!talent) throw new Forbidden("No talent profile");
  return talent;
}

function priceToStr(price: GigRow["price"]): string {
  return price.toString();
}

function serialize(g: GigRow): GigResponse {
  return {
    id: g.id,
    talentId: g.talentId,
    name: g.name,
    description: g.description,
    gigFrontImg: g.gigFrontImg,
    gigSecondImg: g.gigSecondImg,
    gigThirdImg: g.gigThirdImg,
    price: priceToStr(g.price),
    priceType: g.priceType,
    currency: g.currency,
    isActive: g.isActive,
    tags: Array.isArray(g.tags) ? g.tags.map(String) : null,
    createdAt: g.createdAt.toISOString(),
    updatedAt: g.updatedAt.toISOString(),
    version: g.version,
  };
}

/** F-GIG-3: create a gig (price string → Decimal, tags jsonb). */
export async function createGig(userId: string, input: GigCreateRequest): Promise<GigResponse> {
  const talent = await requireTalentProfile(userId);
  const gig = await prisma.gig.create({
    data: {
      talentId: talent.id,
      name: input.name,
      description: input.description,
      gigFrontImg: input.gigFrontImg,
      gigSecondImg: input.gigSecondImg,
      gigThirdImg: input.gigThirdImg,
      price: input.price, // string Decimal accepted by Prisma Decimal
      priceType: input.priceType,
      currency: input.currency ?? "USD",
      tags: input.tags ?? undefined,
      isActive: input.isActive ?? true,
    },
  });
  return serialize(gig);
}

/** F-GIG-7: own gigs, optional isActive filter (page-number). */
export async function myGigs(
  userId: string,
  isActive?: boolean,
  page = 1,
  pageSize?: number,
): Promise<PageResult<GigResponse>> {
  const talent = await requireTalentProfile(userId);
  const { page: p, pageSize: size, offset } = normalizePage({ page, pageSize });
  const where = { talentId: talent.id, ...(isActive !== undefined ? { isActive } : {}) };
  const total = await prisma.gig.count({ where });
  const rows = await prisma.gig.findMany({
    where,
    orderBy: { createdAt: "desc" },
    skip: offset,
    take: size,
  });
  return buildPageResult(rows.map(serialize), total, p, size);
}

/** F-GIG-1: list gigs for a talent (page-number). */
export async function listGigs(
  talentId: string,
  page = 1,
  pageSize?: number,
): Promise<PageResult<GigResponse>> {
  const talent = await prisma.talentProfile.findUnique({ where: { id: talentId } });
  if (!talent) throw new NotFound("Talent not found");
  const { page: p, pageSize: size, offset } = normalizePage({ page, pageSize });
  const total = await prisma.gig.count({ where: { talentId } });
  const rows = await prisma.gig.findMany({
    where: { talentId },
    orderBy: { createdAt: "desc" },
    skip: offset,
    take: size,
  });
  return buildPageResult(rows.map(serialize), total, p, size);
}

/** F-GIG-2: retrieve gig + talentInfo (location GeoJSON [lon, lat]). */
export async function getGig(gigId: string): Promise<GigRetrieveResponse> {
  const gig = await prisma.gig.findUnique({ where: { id: gigId } });
  if (!gig) throw new NotFound("Gig not found");

  // talentInfo: Profile fields + User.location (Unsupported → raw SQL coords).
  const profile = await prisma.profile.findMany({
    where: { talentProfile: { gigs: { some: { id: gigId } } } },
    select: {
      firstName: true,
      lastName: true,
      bio: true,
      profilePic: true,
      userId: true,
    },
  });
  const p = profile[0];
  let location: [number, number] | null = null;
  if (p) {
    const [loc] = await prisma.$queryRaw<Array<{ lon: number | null; lat: number | null }>>`
      SELECT ST_X("location") AS "lon", ST_Y("location") AS "lat"
      FROM "User" WHERE id = ${p.userId}
    `;
    if (loc && loc.lon !== null && loc.lat !== null) location = [loc.lon, loc.lat];
  }

  return {
    ...serialize(gig),
    talentInfo: {
      firstName: p?.firstName ?? null,
      lastName: p?.lastName ?? null,
      bio: p?.bio ?? null,
      profilePic: p?.profilePic ?? null,
      location,
    },
  };
}

/** F-GIG-4: update an owned gig (OCC-guarded). */
export async function updateGig(
  userId: string,
  gigId: string,
  version: number,
  input: GigUpdateRequest,
): Promise<GigResponse> {
  const talent = await requireTalentProfile(userId);
  const existing = await prisma.gig.findUnique({ where: { id: gigId } });
  if (!existing) throw new NotFound("Gig not found");
  if (existing.talentId !== talent.id) throw new Forbidden("Not your gig");

  const data: Record<string, unknown> = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.description !== undefined) data.description = input.description;
  if (input.gigFrontImg !== undefined) data.gigFrontImg = input.gigFrontImg;
  if (input.gigSecondImg !== undefined) data.gigSecondImg = input.gigSecondImg;
  if (input.gigThirdImg !== undefined) data.gigThirdImg = input.gigThirdImg;
  if (input.price !== undefined) data.price = input.price;
  if (input.priceType !== undefined) data.priceType = input.priceType;
  if (input.currency !== undefined) data.currency = input.currency;
  if (input.tags !== undefined) data.tags = input.tags;
  if (input.isActive !== undefined) data.isActive = input.isActive;

  const result = await prisma.gig.updateMany({
    where: { id: gigId, version },
    data: { ...data, version: { increment: 1 } },
  });
  if (result.count === 0) {
    const current = await prisma.gig.findUnique({ where: { id: gigId } });
    if (!current) throw new NotFound("Gig not found");
    throw new PreconditionFailed(current.version as number);
  }

  const updated = await prisma.gig.findUnique({ where: { id: gigId } });
  if (!updated) throw new NotFound("Gig not found");
  return serialize(updated);
}

/** F-GIG-5: delete an owned gig (OCC-guarded, 204). */
export async function deleteGig(userId: string, gigId: string, version: number): Promise<void> {
  const talent = await requireTalentProfile(userId);
  const existing = await prisma.gig.findUnique({ where: { id: gigId } });
  if (!existing) throw new NotFound("Gig not found");
  if (existing.talentId !== talent.id) throw new Forbidden("Not your gig");

  const result = await prisma.gig.deleteMany({ where: { id: gigId, version } });
  if (result.count === 0) {
    const current = await prisma.gig.findUnique({ where: { id: gigId } });
    if (!current) throw new NotFound("Gig not found");
    throw new PreconditionFailed(current.version as number);
  }
}

const DEFAULT_RADIUS_METERS = 5000;

/** F-GIG-6: search ACTIVE gigs by location + text (design §4.6). */
export async function searchGigs(
  callerUserId: string,
  input: {
    latitude?: number;
    longitude?: number;
    radiusMeters?: number;
    text?: string;
    page?: number;
    pageSize?: number;
  },
): Promise<PageResult<GigResponse>> {
  let lon = input.longitude;
  let lat = input.latitude;
  if (lon === undefined || lat === undefined) {
    const [row] = await prisma.$queryRaw<Array<{ lon: number | null; lat: number | null }>>`
      SELECT ST_X("location") AS "lon", ST_Y("location") AS "lat"
      FROM "User" WHERE id = ${callerUserId}
    `;
    if (row && row.lon !== null && row.lat !== null) {
      lon = row.lon;
      lat = row.lat;
    }
  }
  if (lon === undefined || lat === undefined) {
    throw new ValidationError({ location: ["latitude/longitude required (none set yet)"] });
  }

  const radius = input.radiusMeters ?? DEFAULT_RADIUS_METERS;
  const { page, pageSize, offset } = normalizePage({ page: input.page, pageSize: input.pageSize });

  const pointExpr = "ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326)::geography";
  const baseFrom = `FROM "Gig" g
     JOIN "TalentProfile" t ON t.id = g."talentId"
     JOIN "Profile" p ON p.id = t."profileId"
     JOIN "User" u ON u.id = p."userId"`;
  const baseWhere = `g."isActive" = true AND u."isAnonymous" = false AND u."isActive" = true
     AND ST_DWithin(u.location::geography, ${pointExpr}, $3::float8)`;

  let sql = `SELECT g.id, g."talentId", g.name, g.description, g."gigFrontImg", g."gigSecondImg",
                    g."gigThirdImg", g.price, g."priceType", g.currency, g."isActive", g.tags,
                    g."createdAt", g."updatedAt", g.version
             ${baseFrom} WHERE ${baseWhere}`;
  let countSql = `SELECT COUNT(*)::int AS n ${baseFrom} WHERE ${baseWhere}`;

  let paramIdx = 4;
  if (input.text) {
    const pt = "$" + paramIdx;
    sql += ` AND (g.name ILIKE ${pt} OR g.description ILIKE ${pt})`;
    countSql += ` AND (g.name ILIKE ${pt} OR g.description ILIKE ${pt})`;
    paramIdx += 1;
  }

  sql += ` ORDER BY ST_Distance(u.location::geography, ${pointExpr}) ASC
           LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`;

  const qparams: unknown[] = [lon, lat, radius];
  const fparams: unknown[] = [lon, lat, radius];
  if (input.text) {
    qparams.push(`%${input.text}%`);
    fparams.push(`%${input.text}%`);
  }
  qparams.push(pageSize, offset);

  const rows = await prisma.$queryRawUnsafe<Array<GigRow>>(sql, ...qparams);
  const countRows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(countSql, ...fparams);
  const total = countRows[0]?.n ?? 0;

  return buildPageResult(rows.map(serialize), total, page, pageSize);
}
