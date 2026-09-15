import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { prisma } from "@pahoy/db";
import { defaultProbes } from "../routes/probes.js";
import { expectNoInternalFields } from "../test/response-hygiene.js";

const app = createApp({ probes: defaultProbes() });
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const password = "password123";

let owner: { accessToken: string; userId: string; email: string };
let other: { accessToken: string; userId: string; email: string };
let ownerTalentId = "";
let skillId = "";
let skillVersion = 1;
const emails: string[] = [];

async function register(prefix: string) {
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
  return { accessToken: res.body.accessToken, userId: res.body.user.id, email };
}

beforeAll(async () => {
  owner = await register("skill-owner");
  other = await register("skill-other");

  // owner's talent profile id
  const op = await prisma.profile.findUniqueOrThrow({ where: { userId: owner.userId } });
  ownerTalentId = (await prisma.talentProfile.findUniqueOrThrow({ where: { profileId: op.id } })).id;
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

describe("POST /v1/skills/create", () => {
  it("creates a skill with proficiency + years validation", async () => {
    const res = await request(app)
      .post("/v1/skills/create")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ name: "PostgreSQL", description: "SQL + tuning", proficiency: 4, years: 3 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: expect.any(String),
      talentId: ownerTalentId,
      name: "PostgreSQL",
      description: "SQL + tuning",
      proficiency: 4,
      years: 3,
      version: 1,
    });
    expectNoInternalFields(res.body);
    skillId = res.body.id;
    skillVersion = 1;
  });

  it("rejects proficiency outside 1..5 → 422", async () => {
    const res = await request(app)
      .post("/v1/skills/create")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ name: "Bad", proficiency: 6, years: 3 });
    expect(res.status).toBe(422);
  });

  it("rejects years not in {0,1,3,5,7} → 422", async () => {
    const res = await request(app)
      .post("/v1/skills/create")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ name: "BadYears", proficiency: 3, years: 2 });
    expect(res.status).toBe(422);
  });

  it("requires auth", async () => {
    const res = await request(app).post("/v1/skills/create").send({ name: "x", proficiency: 1, years: 0 });
    expect(res.status).toBe(401);
  });
});

describe("GET /v1/skills/my-skills + list + retrieve", () => {
  it("my-skills returns the owner's skills", async () => {
    const res = await request(app)
      .get("/v1/skills/my-skills")
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      data: [{ id: skillId, name: "PostgreSQL" }],
      meta: { page: 1, total: 1, totalPages: 1 },
    });
    expectNoInternalFields(res.body);
  });

  it("list?talent= returns skills for a talent", async () => {
    const res = await request(app)
      .get(`/v1/skills/list?talent=${ownerTalentId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data[0].name).toBe("PostgreSQL");
  });

  it("retrieve/:skillId returns a skill + ETag", async () => {
    const res = await request(app)
      .get(`/v1/skills/retrieve/${skillId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(skillId);
    expect(res.headers.etag).toBe("v1");
    expectNoInternalFields(res.body);
  });
});

describe("PATCH /v1/skills/update/:skillId (OCC + ownership)", () => {
  it("updates an owned skill with correct If-Match", async () => {
    const res = await request(app)
      .patch(`/v1/skills/update/${skillId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("If-Match", String(skillVersion))
      .send({ proficiency: 5, years: 5 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ proficiency: 5, years: 5, version: skillVersion + 1 });
    skillVersion += 1;
  });

  it("stale If-Match → 412 + currentVersion", async () => {
    const res = await request(app)
      .patch(`/v1/skills/update/${skillId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("If-Match", String(skillVersion - 1))
      .send({ name: "x" });
    expect(res.status).toBe(412);
    expect(res.body.error.currentVersion).toBe(skillVersion);
  });

  it("missing If-Match → 428", async () => {
    const res = await request(app)
      .patch(`/v1/skills/update/${skillId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ name: "x" });
    expect(res.status).toBe(428);
  });

  it("403 when updating another user's skill", async () => {
    const res = await request(app)
      .patch(`/v1/skills/update/${skillId}`)
      .set("Authorization", `Bearer ${other.accessToken}`)
      .set("If-Match", String(skillVersion))
      .send({ name: "x" });
    expect(res.status).toBe(403);
  });
});

describe("DELETE /v1/skills/delete/:skillId", () => {
  it("deletes an owned skill with correct If-Match → 204", async () => {
    const res = await request(app)
      .delete(`/v1/skills/delete/${skillId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("If-Match", String(skillVersion));
    expect(res.status).toBe(204);
  });

  it("403 on a foreign skill (still exists, owned by someone else)", async () => {
    // Create a fresh skill owned by the owner; attempt delete as `other`.
    const created = await request(app)
      .post("/v1/skills/create")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ name: "FreshSkill", proficiency: 2, years: 0 });
    expect(created.status).toBe(201);
    const freshId = created.body.id as string;

    const res = await request(app)
      .delete(`/v1/skills/delete/${freshId}`)
      .set("Authorization", `Bearer ${other.accessToken}`)
      .set("If-Match", "1");
    expect(res.status).toBe(403);
  });
});

describe("GET /v1/skills/search (geo)", () => {
  it("searches skills near a point (text + proficiency filters)", async () => {
    // owner has a location set via update-location.
    await request(app)
      .patch("/v1/auth/update-location")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("If-Match", "1")
      .send({ latitude: 19.4326, longitude: -99.1332 });

    const skill = await request(app)
      .post("/v1/skills/create")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ name: "Redis", description: "caching", proficiency: 3, years: 1 });
    expect(skill.status).toBe(201);

    const res = await request(app)
      .get(
        `/v1/skills/search?latitude=19.4326&longitude=-99.1332&radiusMeters=10000&text=redis&proficiency=3`,
      )
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(res.status).toBe(200);
    const found = res.body.data.map((r: { name: string }) => r.name);
    expect(found).toContain("Redis");
  });
});
