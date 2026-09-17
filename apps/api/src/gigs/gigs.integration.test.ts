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
let gigId = "";
let gigVersion = 1;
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

afterAll(async () => {
  const users = await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  if (ids.length > 0) {
    await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.gig.deleteMany({ where: { talent: { profile: { userId: { in: ids } } } } });
    await prisma.profile.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.$disconnect();
});

async function createGigBody(overrides: Record<string, unknown> = {}): Promise<request.Response> {
  return await request(app)
    .post("/v1/gigs/create")
    .set("Authorization", `Bearer ${owner.accessToken}`)
    .send({
      name: "Logo Design",
      description: "Custom logo",
      price: "1500",
      priceType: "Fixed",
      currency: "USD",
      tags: ["design", "branding"],
      ...overrides,
    });
}

describe("POST /v1/gigs/create", () => {
  beforeAll(async () => {
    owner = await register("gig-owner");
    other = await register("gig-other");
  });

  it("creates a gig with price string round-trip + tags", async () => {
    const res = await createGigBody();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: expect.any(String),
      name: "Logo Design",
      price: "1500", // Decimal → string round-trip (NFR-9)
      priceType: "Fixed",
      isActive: true,
      tags: ["design", "branding"],
      version: 1,
    });
    expectNoInternalFields(res.body);
    gigId = res.body.id;
    gigVersion = 1;
  });

  it("defaults the currency to USD and persists an explicit one", async () => {
    const usd = await createGigBody();
    expect(usd.status).toBe(201);
    expect(usd.body.currency).toBe("USD");

    const ves = await createGigBody({ currency: "VES" });
    expect(ves.status).toBe(201);
    expect(ves.body.currency).toBe("VES");
  });

  it("rejects an unknown currency → 422", async () => {
    const res = await createGigBody({ currency: "EUR" });
    expect(res.status).toBe(422);
    expect(res.body.error.details.currency).toBeDefined();
  });

  it("requires a currency → 422", async () => {
    const res = await request(app)
      .post("/v1/gigs/create")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ name: "No currency", description: "d", price: "10", priceType: "Fixed" });
    expect(res.status).toBe(422);
    expect(res.body.error.details.currency).toBeDefined();
  });

  it("rejects non-string price (number) → 422", async () => {
    const res = await createGigBody({ price: 1500.0 });
    expect(res.status).toBe(422);
  });

  it("rejects a missing description → 422 (required)", async () => {
    const res = await request(app)
      .post("/v1/gigs/create")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ name: "No desc", price: "10.00", priceType: "Fixed" });
    expect(res.status).toBe(422);
  });

  it("requires auth", async () => {
    const res = await request(app).post("/v1/gigs/create").send({
      name: "x",
      description: "x",
      price: "1",
      priceType: "Fixed",
    });
    expect(res.status).toBe(401);
  });
});

describe("GET /v1/gigs/retrieve/:gigId (+ talentInfo)", () => {
  it("returns gig + talentInfo with location GeoJSON [lon,lat]", async () => {
    // Set the owner's location for talentInfo.
    const ul = await request(app)
      .patch("/v1/auth/update-location")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("If-Match", "1")
      .send({ latitude: 19.4326, longitude: -99.1332 });
    expect(ul.status).toBe(200);

    const res = await request(app)
      .get(`/v1/gigs/retrieve/${gigId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(gigId);
    expect(res.body.talentInfo).toMatchObject({
      firstName: null,
      lastName: null,
      bio: null,
      profilePic: null,
    });
    expect(res.body.talentInfo.location).toEqual([-99.1332, 19.4326]); // [lon, lat]
    expect(res.headers.etag).toBe("v1");
    expectNoInternalFields(res.body);
  });

  it("404 for unknown gig", async () => {
    const res = await request(app)
      .get(`/v1/gigs/retrieve/00000000-0000-4000-8000-000000000000`)
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(res.status).toBe(404);
  });
});

describe("GET /v1/gigs/list + my-gigs", () => {
  it("list?talent= returns the gig", async () => {
    const op = await prisma.profile.findUniqueOrThrow({ where: { userId: owner.userId } });
    const talentId = (await prisma.talentProfile.findUniqueOrThrow({ where: { profileId: op.id } })).id;
    const res = await request(app)
      .get(`/v1/gigs/list?talent=${talentId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((g: { id: string }) => g.id)).toContain(gigId);
    expectNoInternalFields(res.body);
  });

  it("my-gigs returns own gigs and filters by isActive", async () => {
    const res = await request(app)
      .get("/v1/gigs/my-gigs")
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);

    const inactive = await request(app)
      .get("/v1/gigs/my-gigs?isActive=false")
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(inactive.status).toBe(200);
    expect(inactive.body.data.every((g: { isActive: boolean }) => g.isActive === false)).toBe(true);
  });
});

describe("PATCH /v1/gigs/update/:gigId (OCC + ownership)", () => {
  it("updates an owned gig (price round-trip) with correct If-Match", async () => {
    const res = await request(app)
      .patch(`/v1/gigs/update/${gigId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("If-Match", String(gigVersion))
      .send({ price: "2200", isActive: false });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ price: "2200", isActive: false, version: gigVersion + 1 });
    gigVersion += 1;
  });

  it("stale If-Match → 412 + currentVersion", async () => {
    const res = await request(app)
      .patch(`/v1/gigs/update/${gigId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("If-Match", String(gigVersion - 1))
      .send({ name: "x" });
    expect(res.status).toBe(412);
    expect(res.body.error.currentVersion).toBe(gigVersion);
  });

  it("403 on another user's gig", async () => {
    const res = await request(app)
      .patch(`/v1/gigs/update/${gigId}`)
      .set("Authorization", `Bearer ${other.accessToken}`)
      .set("If-Match", String(gigVersion))
      .send({ name: "x" });
    expect(res.status).toBe(403);
  });
});

describe("GET /v1/gigs/search (active-only geo)", () => {
  it("finds active gigs near a point and excludes inactive", async () => {
    // This gig was set inactive above; reactivate it for the search.
    await request(app)
      .patch(`/v1/gigs/update/${gigId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("If-Match", String(gigVersion))
      .send({ isActive: true });
    gigVersion += 1;

    const res = await request(app)
      .get(`/v1/gigs/search?latitude=19.4326&longitude=-99.1332&radiusMeters=10000&text=logo`)
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((g: { id: string }) => g.id)).toContain(gigId);
    expect(res.body.data.every((g: { isActive: boolean }) => g.isActive === true)).toBe(true);
    expectNoInternalFields(res.body);
  });

  it("excludes inactive gigs from search", async () => {
    // Deactivate.
    await request(app)
      .patch(`/v1/gigs/update/${gigId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("If-Match", String(gigVersion))
      .send({ isActive: false });
    gigVersion += 1;

    const res = await request(app)
      .get(`/v1/gigs/search?latitude=19.4326&longitude=-99.1332&radiusMeters=10000&text=logo`)
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((g: { id: string }) => g.id)).not.toContain(gigId);
  });
});

describe("DELETE /v1/gigs/delete/:gigId", () => {
  it("deletes an owned gig with correct If-Match → 204", async () => {
    const res = await request(app)
      .delete(`/v1/gigs/delete/${gigId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("If-Match", String(gigVersion));
    expect(res.status).toBe(204);
  });

  it("404 after deletion", async () => {
    const res = await request(app)
      .get(`/v1/gigs/retrieve/${gigId}`)
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(res.status).toBe(404);
  });
});
