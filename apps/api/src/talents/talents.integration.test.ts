import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { prisma, buildDistanceQuery } from "@pahoy/db";
import { defaultProbes } from "../routes/probes.js";
import { expectNoInternalFields } from "../test/response-hygiene.js";

const app = createApp({ probes: defaultProbes() });
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const password = "password123";

const CDMX = { latitude: 19.4326, longitude: -99.1332 };

type Account = { accessToken: string; userId: string; email: string; talentId: string };
const emails: string[] = [];
let caller: Account;
let near: Account;
let mid: Account;
let far: Account;
let anon: Account;

async function register(prefix: string): Promise<Account> {
  const email = `${prefix}-${uniq()}@example.com`;
  emails.push(email);
  const res = await request(app)
    .post("/v1/auth/register")
    .send({
      username: `${prefix}-${uniq()}`,
      email,
      password,
      passwordConfirm: password,
    });
  expect(res.status).toBe(201);
  const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: res.body.user.id } });
  const talent = await prisma.talentProfile.findUniqueOrThrow({ where: { profileId: profile.id } });
  return { accessToken: res.body.accessToken, userId: res.body.user.id, email, talentId: talent.id };
}

async function setLocation(account: Account, latitude: number, longitude: number) {
  const res = await request(app)
    .patch("/v1/auth/update-location")
    .set("Authorization", `Bearer ${account.accessToken}`)
    .set("If-Match", "1")
    .send({ latitude, longitude });
  expect(res.status).toBe(200);
}

beforeAll(async () => {
  caller = await register("tal-caller");
  near = await register("tal-near");
  mid = await register("tal-mid");
  far = await register("tal-far");
  anon = await register("tal-anon");

  await setLocation(caller, 19.9, -99.9); // far away, caller is not the search subject
  await setLocation(near, 19.4336, -99.1332); // ~150 m
  await setLocation(mid, 19.48, -99.1332); // ~5 km
  await setLocation(far, 19.6, -99.1332); // ~18 km
  await setLocation(anon, 19.434, -99.1332); // ~150 m (excluded by isAnonymous)

  // Mark the anon account anonymous while keeping it active, so exclusion is
  // attributable to the `isAnonymous` predicate specifically.
  await prisma.user.update({ where: { id: anon.userId }, data: { isAnonymous: true } });
});

afterAll(async () => {
  const users = await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  if (ids.length > 0) {
    await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.profile.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.$disconnect();
});

describe("GET /v1/talents/search", () => {
  it("returns talents ordered by distance and excludes anonymous accounts", async () => {
    const res = await request(app)
      .get(`/v1/talents/search?latitude=${CDMX.latitude}&longitude=${CDMX.longitude}&radiusMeters=50000`)
      .set("Authorization", `Bearer ${caller.accessToken}`);
    expect(res.status).toBe(200);

    const ids = res.body.data.map((t: { id: string }) => t.id);
    expect(ids).toContain(near.talentId);
    expect(ids).toContain(mid.talentId);
    expect(ids).toContain(far.talentId);
    expect(ids).not.toContain(anon.talentId); // isAnonymous excluded

    // Distance ordering: near < mid < far.
    expect(ids.indexOf(near.talentId)).toBeLessThan(ids.indexOf(mid.talentId));
    expect(ids.indexOf(mid.talentId)).toBeLessThan(ids.indexOf(far.talentId));

    // Shape: distance + location [lon, lat] + skills/gigCount.
    const nearItem = res.body.data.find((t: { id: string }) => t.id === near.talentId);
    expect(nearItem.distanceMeters).toBeGreaterThan(0);
    expect(nearItem.location).toEqual([-99.1332, 19.4336]);
    expect(Array.isArray(nearItem.skills)).toBe(true);
    expect(nearItem.gigCount).toBe(0);
    // Nested items (skills + location) must not leak internals either.
    expectNoInternalFields(res.body);
  });

  it("honors explicit coordinates (override) — searching near the far talent ranks it first", async () => {
    const res = await request(app)
      .get(`/v1/talents/search?latitude=19.6&longitude=-99.1332&radiusMeters=5000`)
      .set("Authorization", `Bearer ${caller.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data[0]?.id).toBe(far.talentId);
  });

  it("respects the radius (tight radius excludes distant talents)", async () => {
    const res = await request(app)
      .get(`/v1/talents/search?latitude=${CDMX.latitude}&longitude=${CDMX.longitude}&radiusMeters=2000`)
      .set("Authorization", `Bearer ${caller.accessToken}`);
    expect(res.status).toBe(200);
    const ids = res.body.data.map((t: { id: string }) => t.id);
    expect(ids).toContain(near.talentId);
    expect(ids).not.toContain(far.talentId);
  });

  it("requires auth", async () => {
    const res = await request(app).get(
      `/v1/talents/search?latitude=${CDMX.latitude}&longitude=${CDMX.longitude}`,
    );
    expect(res.status).toBe(401);
  });
});

describe("geospatial index usage (design §4.6)", () => {
  it("uses the GiST index for the generated distance query", async () => {
    // EXPLAIN the exact query the service builds (index-assisted bbox prefilter).
    const built = buildDistanceQuery(
      {
        select: `u.id`,
        from: `"User" u`,
        locationExpr: "u.location",
        point: { longitude: CDMX.longitude, latitude: CDMX.latitude },
        distanceMeters: 50000,
      },
      { limit: 20, offset: 0 },
    );

    // `SET LOCAL` + EXPLAIN must share one connection → run both in a transaction.
    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL enable_seqscan = off`);
      return tx.$queryRawUnsafe<Array<Record<string, string>>>(`EXPLAIN ${built.sql}`, ...built.params);
    });
    const text = plan.map((r) => Object.values(r).join(" ")).join("\n");
    expect(text).toContain("User_location_idx");
  });
});
