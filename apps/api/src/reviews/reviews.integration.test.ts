import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { prisma } from "@pahoy/db";
import { defaultProbes } from "../routes/probes.js";
import { expectNoInternalFields } from "../test/response-hygiene.js";

const app = createApp({ probes: defaultProbes() });
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const password = "password123";

type Account = { accessToken: string; userId: string; email: string };
let talent: Account;
let client: Account;
let outsider: Account;
let reviewId = "";
let reviewVersion = 1;
const emails: string[] = [];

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
  return { accessToken: res.body.accessToken, userId: res.body.user.id, email };
}

beforeAll(async () => {
  talent = await register("rev-talent");
  client = await register("rev-client");
  outsider = await register("rev-outsider");

  // gig → proposal → accept (creates the ContractCrossReview lifecycle record)
  const gig = await request(app)
    .post("/v1/gigs/create")
    .set("Authorization", `Bearer ${talent.accessToken}`)
    .send({ name: "Review Gig", description: "d", price: "500", priceType: "Fixed", currency: "USD" });
  expect(gig.status).toBe(201);

  const proposal = await request(app)
    .post("/v1/contracts/create")
    .set("Authorization", `Bearer ${client.accessToken}`)
    .send({ gig: gig.body.id });
  expect(proposal.status).toBe(201);

  const accepted = await request(app)
    .patch(`/v1/contracts/accept/${proposal.body.id}`)
    .set("Authorization", `Bearer ${client.accessToken}`)
    .set("If-Match", "1")
    .send({});
  expect(accepted.status).toBe(200);

  const review = await prisma.contractCrossReview.findUniqueOrThrow({
    where: { contractId: proposal.body.id },
  });
  reviewId = review.id;
  reviewVersion = review.version;
});

afterAll(async () => {
  const users = await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  if (ids.length > 0) {
    await prisma.contract.deleteMany({ where: { gig: { talent: { profile: { userId: { in: ids } } } } } });
    await prisma.idempotencyKey.deleteMany({ where: { userId: { in: ids } } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.gig.deleteMany({ where: { talent: { profile: { userId: { in: ids } } } } });
    await prisma.profile.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.$disconnect();
});

describe("GET /v1/reviews/retrieve/:reviewId", () => {
  it("returns the review + ETag", async () => {
    const res = await request(app)
      .get(`/v1/reviews/retrieve/${reviewId}`)
      .set("Authorization", `Bearer ${client.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: reviewId,
      clientReview: null,
      clientSatisfaction: null,
      talentReview: null,
      talentSatisfaction: null,
      version: 1,
    });
    expect(res.headers.etag).toBe("v1");
    expectNoInternalFields(res.body);
  });

  it("404 for an unknown review", async () => {
    const res = await request(app)
      .get("/v1/reviews/retrieve/00000000-0000-4000-8000-000000000000")
      .set("Authorization", `Bearer ${client.accessToken}`);
    expect(res.status).toBe(404);
  });
});

describe("PATCH /v1/reviews/update/:reviewId — side scoping", () => {
  it("client updates their own fields", async () => {
    const res = await request(app)
      .patch(`/v1/reviews/update/${reviewId}`)
      .set("Authorization", `Bearer ${client.accessToken}`)
      .set("If-Match", String(reviewVersion))
      .send({ clientReview: "Great work", clientSatisfaction: 5 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      clientReview: "Great work",
      clientSatisfaction: 5,
      talentReview: null, // talent side untouched
      version: reviewVersion + 1,
    });
    expectNoInternalFields(res.body);
    reviewVersion += 1;
  });

  it("client cannot write talent fields → 403", async () => {
    const res = await request(app)
      .patch(`/v1/reviews/update/${reviewId}`)
      .set("Authorization", `Bearer ${client.accessToken}`)
      .set("If-Match", String(reviewVersion))
      .send({ talentReview: "sneaky", talentSatisfaction: 1 });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
  });

  it("talent updates their own fields", async () => {
    const res = await request(app)
      .patch(`/v1/reviews/update/${reviewId}`)
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .set("If-Match", String(reviewVersion))
      .send({ talentReview: "Pleasure to work with", talentSatisfaction: 4 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      clientReview: "Great work", // client side preserved
      talentReview: "Pleasure to work with",
      talentSatisfaction: 4,
      version: reviewVersion + 1,
    });
    expectNoInternalFields(res.body);
    reviewVersion += 1;
  });

  it("talent cannot write client fields → 403", async () => {
    const res = await request(app)
      .patch(`/v1/reviews/update/${reviewId}`)
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .set("If-Match", String(reviewVersion))
      .send({ clientSatisfaction: 1 });
    expect(res.status).toBe(403);
  });

  it("outsider → 403", async () => {
    const res = await request(app)
      .patch(`/v1/reviews/update/${reviewId}`)
      .set("Authorization", `Bearer ${outsider.accessToken}`)
      .set("If-Match", String(reviewVersion))
      .send({ clientReview: "x" });
    expect(res.status).toBe(403);
  });

  it("stale If-Match → 412 + currentVersion", async () => {
    const res = await request(app)
      .patch(`/v1/reviews/update/${reviewId}`)
      .set("Authorization", `Bearer ${client.accessToken}`)
      .set("If-Match", "1") // stale
      .send({ clientReview: "x" });
    expect(res.status).toBe(412);
    expect(res.body.error.currentVersion).toBe(reviewVersion);
  });

  it("428 when If-Match is missing", async () => {
    const res = await request(app)
      .patch(`/v1/reviews/update/${reviewId}`)
      .set("Authorization", `Bearer ${client.accessToken}`)
      .send({ clientReview: "x" });
    expect(res.status).toBe(428);
  });
});

describe("GET /v1/reviews/list?gig=", () => {
  it("lists reviews for a gig", async () => {
    const contract = await prisma.contractCrossReview.findUniqueOrThrow({ where: { id: reviewId } });
    const gigId = (await prisma.contract.findUniqueOrThrow({ where: { id: contract.contractId } })).gigId;

    const res = await request(app)
      .get(`/v1/reviews/list?gig=${gigId}`)
      .set("Authorization", `Bearer ${outsider.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: { id: string }) => r.id)).toContain(reviewId);
  });

  it("400/404 for a malformed gig id", async () => {
    const res = await request(app)
      .get("/v1/reviews/list?gig=not-a-uuid")
      .set("Authorization", `Bearer ${outsider.accessToken}`);
    expect(res.status).toBe(404);
  });
});

describe("GET /v1/reviews/my-reviews (filters)", () => {
  it("client sees their review", async () => {
    const res = await request(app)
      .get("/v1/reviews/my-reviews")
      .set("Authorization", `Bearer ${client.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: { id: string }) => r.id)).toContain(reviewId);
    expectNoInternalFields(res.body);
  });

  it("talent sees the review too", async () => {
    const res = await request(app)
      .get("/v1/reviews/my-reviews")
      .set("Authorization", `Bearer ${talent.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: { id: string }) => r.id)).toContain(reviewId);
  });

  it("outsider sees none", async () => {
    const res = await request(app)
      .get("/v1/reviews/my-reviews")
      .set("Authorization", `Bearer ${outsider.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: { id: string }) => r.id)).not.toContain(reviewId);
  });

  it("filters by minClientSatisfaction", async () => {
    const res = await request(app)
      .get("/v1/reviews/my-reviews?minClientSatisfaction=5")
      .set("Authorization", `Bearer ${client.accessToken}`);
    expect(res.status).toBe(200);
    expect(
      res.body.data.every((r: { clientSatisfaction: number | null }) => (r.clientSatisfaction ?? 0) >= 5),
    ).toBe(true);
  });

  it("filters by contractId", async () => {
    const review = await prisma.contractCrossReview.findUniqueOrThrow({ where: { id: reviewId } });
    const res = await request(app)
      .get(`/v1/reviews/my-reviews?contractId=${review.contractId}`)
      .set("Authorization", `Bearer ${client.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: { id: string }) => r.id)).toEqual([reviewId]);
  });
});
