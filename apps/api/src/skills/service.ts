import { prisma } from "@pahoy/db";
import {
  NotFound,
  Forbidden,
  PreconditionFailed,
  ValidationError,
} from "@pahoy/shared";
import { buildPageResult, normalizePage, type PageResult } from "@pahoy/shared/pagination";
import type { SkillCreateRequest, SkillUpdateRequest } from "@pahoy/shared/schemas";

export interface SkillResponse {
  id: string;
  talentId: string;
  name: string;
  description: string;
  proficiency: number;
  years: number;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** Resolve the authenticated user's TalentProfile id, or 403 if absent. */
async function requireTalentProfile(userId: string): Promise<{ id: string }> {
  const profile = await prisma.profile.findUnique({
    where: { userId },
    select: { talentProfile: { select: { id: true } } },
  });
  const talent = profile?.talentProfile;
  if (!talent) throw new Forbidden("No talent profile");
  return talent;
}

/** Require the skill is owned by the caller's talent profile. */
async function requireOwnedSkill(userId: string, skillId: string): Promise<SkillWithOwner> {
  const talent = await requireTalentProfile(userId);
  const skill = await prisma.skill.findUnique({ where: { id: skillId } });
  if (!skill) throw new NotFound("Skill not found");
  if (skill.talentId !== talent.id) throw new Forbidden("Not your skill");
  return skill;
}

type SkillWithOwner = {
  id: string;
  talentId: string;
  name: string;
  description: string;
  proficiency: number;
  years: number;
  createdAt: Date;
  updatedAt: Date;
  version: number;
};

/** F-SKILL-4: create a skill for the authenticated TalentProfile. */
export async function createSkill(
  userId: string,
  input: SkillCreateRequest,
): Promise<SkillResponse> {
  const talent = await requireTalentProfile(userId);
  const skill = await prisma.skill.create({
    data: {
      talentId: talent.id,
      name: input.name,
      description: input.description ?? "",
      proficiency: input.proficiency,
      years: input.years,
    },
  });
  return serialize(skill);
}

/** F-SKILL-7: list the authenticated user's skills (page-number). */
export async function mySkills(
  userId: string,
  page = 1,
  pageSize = undefined as number | undefined,
): Promise<PageResult<SkillResponse>> {
  const talent = await requireTalentProfile(userId);
  const { page: p, pageSize: size, offset } = normalizePage({ page, pageSize });
  const total = await prisma.skill.count({ where: { talentId: talent.id } });
  const rows = await prisma.skill.findMany({
    where: { talentId: talent.id },
    orderBy: { createdAt: "asc" },
    skip: offset,
    take: size,
  });
  return buildPageResult(rows.map(serialize), total, p, size);
}

/** F-SKILL-2: list skills for a talent (page-number). */
export async function listSkills(
  talentId: string,
  page = 1,
  pageSize?: number,
): Promise<PageResult<SkillResponse>> {
  const talent = await prisma.talentProfile.findUnique({ where: { id: talentId } });
  if (!talent) throw new NotFound("Talent not found");
  const { page: p, pageSize: size, offset } = normalizePage({ page, pageSize });
  const total = await prisma.skill.count({ where: { talentId } });
  const rows = await prisma.skill.findMany({
    where: { talentId },
    orderBy: { createdAt: "asc" },
    skip: offset,
    take: size,
  });
  return buildPageResult(rows.map(serialize), total, p, size);
}

/** F-SKILL-3: retrieve a skill. */
export async function getSkill(skillId: string): Promise<SkillResponse> {
  const skill = await prisma.skill.findUnique({ where: { id: skillId } });
  if (!skill) throw new NotFound("Skill not found");
  return serialize(skill);
}

/** F-SKILL-5: update an owned skill (OCC-guarded). */
export async function updateSkill(
  userId: string,
  skillId: string,
  version: number,
  input: SkillUpdateRequest,
): Promise<SkillResponse> {
  await requireOwnedSkill(userId, skillId);

  const data: Record<string, unknown> = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.description !== undefined) data.description = input.description;
  if (input.proficiency !== undefined) data.proficiency = input.proficiency;
  if (input.years !== undefined) data.years = input.years;

  const result = await prisma.skill.updateMany({
    where: { id: skillId, version },
    data: { ...data, version: { increment: 1 } },
  });
  if (result.count === 0) {
    const current = await prisma.skill.findUnique({ where: { id: skillId } });
    if (!current) throw new NotFound("Skill not found");
    throw new PreconditionFailed(current.version);
  }

  const updated = await prisma.skill.findUnique({ where: { id: skillId } });
  if (!updated) throw new NotFound("Skill not found");
  return serialize(updated);
}

/** F-SKILL-6: delete an owned skill (OCC-guarded, 204). */
export async function deleteSkill(
  userId: string,
  skillId: string,
  version: number,
): Promise<void> {
  await requireOwnedSkill(userId, skillId);
  const result = await prisma.skill.deleteMany({ where: { id: skillId, version } });
  if (result.count === 0) {
    const current = await prisma.skill.findUnique({ where: { id: skillId } });
    if (!current) throw new NotFound("Skill not found");
    throw new PreconditionFailed(current.version);
  }
}

const DEFAULT_RADIUS_METERS = 5000;

/**
 * F-SKILL-1: geospatial search over talents' skills. Joins
 * Skill → TalentProfile → Profile → User; excludes anonymous + inactive users;
 * orders by ST_Distance from the search point (design §4.6, coordinates
 * [lon, lat]). Center point = explicit lat/lon else the caller's stored
 * location. Text (ILIKE) + proficiency filters optional.
 */
export async function searchSkills(
  callerUserId: string,
  input: {
    latitude?: number;
    longitude?: number;
    radiusMeters?: number;
    text?: string;
    proficiency?: number;
    page?: number;
    pageSize?: number;
  },
): Promise<PageResult<SkillResponse>> {
  let lon = input.longitude;
  let lat = input.latitude;

  if (lon === undefined || lat === undefined) {
    // Fall back to the caller's stored location (design §4.6).
    // `location` is Unsupported(geometry) — read the coords via raw SQL.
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

  const radius = input.radiusMeters ?? DEFAULT_RADIUS_METERS;
  const { page, pageSize, offset } = normalizePage({ page: input.page, pageSize: input.pageSize });

  const pointExpr = "ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326)::geography";
  const baseFrom =
    `FROM "Skill" s
     JOIN "TalentProfile" t ON t.id = s."talentId"
     JOIN "Profile" p ON p.id = t."profileId"
     JOIN "User" u ON u.id = p."userId"`;
  const baseWhere =
    `u."isAnonymous" = false AND u."isActive" = true
     AND ST_DWithin(u.location::geography, ${pointExpr}, $3::float8)`;

  // Select + count.
  let sql = `SELECT s.id, s."talentId", s.name, s.description, s.proficiency, s.years,
                   s."createdAt", s."updatedAt", s.version
             ${baseFrom} WHERE ${baseWhere}`;
  let countSql = `SELECT COUNT(*)::int AS n ${baseFrom} WHERE ${baseWhere}`;

  let paramIdx = 4; // $1..$3 = point+radius
  const addClause = (clause: string) => {
    sql += ` AND ${clause}`;
    countSql += ` AND ${clause}`;
  };

  if (input.text) {
    const pt = "$" + paramIdx;
    addClause(`(s.name ILIKE ${pt} OR s.description ILIKE ${pt})`);
    paramIdx += 1;
  }
  if (input.proficiency !== undefined) {
    addClause(`s.proficiency = $${paramIdx}`);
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
  if (input.proficiency !== undefined) {
    qparams.push(input.proficiency);
    fparams.push(input.proficiency);
  }
  qparams.push(pageSize, offset);

  const rows = await prisma.$queryRawUnsafe<Array<SkillWithOwner>>(sql, ...qparams);
  const countRows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(countSql, ...fparams);
  const total = countRows[0]?.n ?? 0;

  return buildPageResult(rows.map(serialize), total, page, pageSize);
}

function serialize(s: SkillWithOwner): SkillResponse {
  return {
    id: s.id,
    talentId: s.talentId,
    name: s.name,
    description: s.description,
    proficiency: s.proficiency,
    years: s.years,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
    version: s.version,
  };
}