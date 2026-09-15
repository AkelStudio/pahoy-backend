import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { prisma } from "@pahoy/db";
import { defaultProbes } from "../routes/probes.js";
import { expectNoInternalFields } from "../test/response-hygiene.js";

const app = createApp({ probes: defaultProbes() });
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const password = "password123";

let accessToken = "";
let userId = "";
let email = "";

beforeAll(async () => {
  email = `profile-${uniq()}@example.com`;
  const reg = await request(app)
    .post("/v1/auth/register")
    .send({
      username: `profile-${uniq()}`,
      email,
      password,
      passwordConfirm: password,
    });
  expect(reg.status).toBe(201);
  accessToken = reg.body.accessToken as string;
  userId = reg.body.user.id as string;
});

afterAll(async () => {
  const users = await prisma.user.findMany({
    where: { email: { startsWith: "profile-" } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  if (ids.length > 0) {
    await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.profile.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.$disconnect();
});

async function profileVersion(): Promise<{ version: number; id: string }> {
  return await prisma.profile.findUniqueOrThrow({ where: { userId }, select: { version: true, id: true } });
}

describe("GET /v1/profile/retrieve (F-PROF-1)", () => {
  it("returns the authenticated profile with version + ETag + gigCount", async () => {
    const res = await request(app).get("/v1/profile/retrieve").set("Authorization", `Bearer ${accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: expect.any(String),
      userId,
      firstName: null,
      lastName: null,
      birthDate: null,
      bio: null,
      phoneNumber: null,
      documentId: null,
      profilePic: null,
      kycVerified: false,
      onboardingComplete: false,
      gigCount: 0,
      version: 1,
    });
    expect(res.headers.etag).toBe("v1");
    expect(res.body).not.toHaveProperty("passwordHash");
    expectNoInternalFields(res.body);
  });

  it("requires auth", async () => {
    const res = await request(app).get("/v1/profile/retrieve");
    expect(res.status).toBe(401);
  });
});

describe("PATCH /v1/profile/update (F-PROF-2)", () => {
  it("rejects a partial first update missing onboarding fields → 422", async () => {
    const { version } = await profileVersion();
    const res = await request(app)
      .patch("/v1/profile/update")
      .set("Authorization", `Bearer ${accessToken}`)
      .set("If-Match", String(version))
      .send({ bio: "hello" });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("completes onboarding with all required fields → 200, version increments, gigCount", async () => {
    const { version } = await profileVersion();
    const res = await request(app)
      .patch("/v1/profile/update")
      .set("Authorization", `Bearer ${accessToken}`)
      .set("If-Match", String(version))
      .send({
        firstName: "Jane",
        lastName: "Doe",
        birthDate: "1995-06-15",
        documentId: "AB123456",
        bio: "Senior designer",
      });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      firstName: "Jane",
      lastName: "Doe",
      birthDate: "1995-06-15",
      documentId: "AB123456",
      bio: "Senior designer",
      onboardingComplete: true,
      version: version + 1,
      gigCount: 0,
    });
    expect(res.headers.etag).toBe(`v${version + 1}`);
    expectNoInternalFields(res.body);
  });

  it("allows subsequent partial updates (bio) without re-onboarding", async () => {
    const { version } = await profileVersion();
    const res = await request(app)
      .patch("/v1/profile/update")
      .set("Authorization", `Bearer ${accessToken}`)
      .set("If-Match", String(version))
      .send({ bio: "Updated bio" });
    expect(res.status).toBe(200);
    expect(res.body.bio).toBe("Updated bio");
    expect(res.body.version).toBe(version + 1);
  });

  it("returns 428 when If-Match is missing", async () => {
    const res = await request(app)
      .patch("/v1/profile/update")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ bio: "x" });
    expect(res.status).toBe(428);
  });

  it("returns 412 with currentVersion on stale If-Match", async () => {
    // Use a version that is 2 behind the current one.
    const { version } = await profileVersion();
    const stale = Math.max(1, version - 2);
    const res = await request(app)
      .patch("/v1/profile/update")
      .set("Authorization", `Bearer ${accessToken}`)
      .set("If-Match", String(stale))
      .send({ bio: "stale" });
    expect(res.status).toBe(412);
    expect(res.body.error.code).toBe("PRECONDITION_FAILED");
    expect(res.body.error.currentVersion).toBe(version);
  });

  it("accepts a presigned pic key (URL/key, not multipart) — sets profilePic", async () => {
    const { version } = await profileVersion();
    const res = await request(app)
      .patch("/v1/profile/update")
      .set("Authorization", `Bearer ${accessToken}`)
      .set("If-Match", String(version))
      .send({ profilePic: `${userId}/profile/pic.png` });
    expect(res.status).toBe(200);
    expect(res.body.profilePic).toBe(`${userId}/profile/pic.png`);
  });
});
describe("PATCH /v1/profile/update — concurrent edits (OCC)", () => {
  it("two concurrent edits with the same If-Match → exactly one 200, one 412", async () => {
    const { version } = await profileVersion();

    const [a, b] = await Promise.all([
      request(app)
        .patch("/v1/profile/update")
        .set("Authorization", `Bearer ${accessToken}`)
        .set("If-Match", String(version))
        .send({ bio: "edit-a" }),
      request(app)
        .patch("/v1/profile/update")
        .set("Authorization", `Bearer ${accessToken}`)
        .set("If-Match", String(version))
        .send({ bio: "edit-b" }),
    ]);

    const statuses = [a.status, b.status].sort((x, y) => x - y);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses).toContain(412);

    // Only one edit was applied; version advanced exactly once.
    const after = await prisma.profile.findUniqueOrThrow({ where: { userId } });
    expect(after.version).toBe(version + 1);
    expect(["edit-a", "edit-b"]).toContain(after.bio);
  });
});
