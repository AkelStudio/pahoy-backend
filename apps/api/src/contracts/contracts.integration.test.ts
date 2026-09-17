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
let gig1 = "";
let gig2 = "";
let contract1 = "";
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

async function createGig(owner: Account, name: string, price = "1500", currency?: string): Promise<string> {
  const res = await request(app)
    .post("/v1/gigs/create")
    .set("Authorization", `Bearer ${owner.accessToken}`)
    .send({
      name,
      description: `${name} desc`,
      price,
      priceType: "Fixed",
      ...(currency ? { currency } : {}),
    });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function createContract(account: Account, gig: string, key?: string) {
  let req = request(app).post("/v1/contracts/create").set("Authorization", `Bearer ${account.accessToken}`);
  if (key) req = req.set("Idempotency-Key", key);
  return req.send({ gig });
}

beforeAll(async () => {
  talent = await register("ctr-talent");
  client = await register("ctr-client");
  outsider = await register("ctr-outsider");
  gig1 = await createGig(talent, "Gig One", "1500");
  gig2 = await createGig(talent, "Gig Two", "300");

  const created = await createContract(client, gig1);
  expect(created.status).toBe(201);
  contract1 = created.body.id as string;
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

describe("POST /v1/contracts/create", () => {
  it("creates a Proposal with price defaulted from the gig", async () => {
    const res = await createContract(client, gig2);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: expect.any(String),
      gigId: gig2,
      clientId: null, // null until accept (F-CTR-6)
      status: "Proposal",
      price: "300", // defaulted from gig
      priceType: "Fixed",
      version: 1,
    });
    expectNoInternalFields(res.body);
  });

  it("defaults price from the gig but honors an explicit override", async () => {
    const res = await request(app)
      .post("/v1/contracts/create")
      .set("Authorization", `Bearer ${client.accessToken}`)
      .send({ gig: gig1, price: "999" });
    expect(res.status).toBe(201);
    expect(res.body.price).toBe("999");
  });

  it("inherits the gig's currency", async () => {
    const vesGig = await createGig(talent, "VES Gig", "500", "VES");
    const res = await createContract(client, vesGig);
    expect(res.status).toBe(201);
    expect(res.body.currency).toBe("VES");
  });

  it("404 for an unknown gig", async () => {
    const res = await createContract(client, "00000000-0000-4000-8000-000000000000");
    expect(res.status).toBe(404);
  });

  it("requires auth", async () => {
    const res = await request(app).post("/v1/contracts/create").send({ gig: gig1 });
    expect(res.status).toBe(401);
  });
});

describe("POST /v1/contracts/create — Idempotency-Key", () => {
  it("replays the stored response for the same key + identical body", async () => {
    const key = `idem-${uniq()}`;
    const first = await createContract(client, gig1, key);
    expect(first.status).toBe(201);
    const second = await createContract(client, gig1, key);
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id); // no re-execution
  });

  it("409 when the same key is reused with a different body", async () => {
    const key = `idem-${uniq()}`;
    const first = await createContract(client, gig1, key);
    expect(first.status).toBe(201);
    const mismatch = await createContract(client, gig2, key);
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe("CONFLICT");
  });
});

describe("GET /v1/contracts/list (filters + enrichment)", () => {
  it("lists contracts accessible to the gig's talent, enriched", async () => {
    const res = await request(app)
      .get("/v1/contracts/list")
      .set("Authorization", `Bearer ${talent.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.meta.page).toBe(1);
    const item = res.body.data.find((c: { id: string }) => c.id === contract1);
    expect(item).toBeTruthy();
    expect(item.gigName).toBe("Gig One");
    expect(item.gigFrontImage).toBeNull();
    // clientId is null for a fresh proposal → talent's counterparty is null.
    expect(item.counterpartyName).toBeNull();
    expect(item.counterpartyVerified).toBeNull();
    expectNoInternalFields(res.body);
  });

  it("filters by status", async () => {
    const res = await request(app)
      .get("/v1/contracts/list?status=Proposal")
      .set("Authorization", `Bearer ${talent.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.every((c: { status: string }) => c.status === "Proposal")).toBe(true);

    const none = await request(app)
      .get("/v1/contracts/list?status=Canceled")
      .set("Authorization", `Bearer ${talent.accessToken}`);
    expect(none.status).toBe(200);
    expect(none.body.data.length).toBe(0);
  });

  it("filters by price bounds", async () => {
    const res = await request(app)
      .get("/v1/contracts/list?minPrice=1000&maxPrice=2000")
      .set("Authorization", `Bearer ${talent.accessToken}`);
    expect(res.status).toBe(200);
    const prices = res.body.data.map((c: { price: string }) => Number(c.price));
    expect(prices.every((p: number) => p >= 1000 && p <= 2000)).toBe(true);
  });
});

describe("GET /v1/contracts/retrieve/:contractId — access control", () => {
  it("allows the gig's talent", async () => {
    const res = await request(app)
      .get(`/v1/contracts/retrieve/${contract1}`)
      .set("Authorization", `Bearer ${talent.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(contract1);
    expect(res.headers.etag).toBe("v1");
    expectNoInternalFields(res.body);
  });

  it("403 for an outsider", async () => {
    const res = await request(app)
      .get(`/v1/contracts/retrieve/${contract1}`)
      .set("Authorization", `Bearer ${outsider.accessToken}`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
  });

  it("404 for an unknown contract id", async () => {
    const res = await request(app)
      .get("/v1/contracts/retrieve/00000000-0000-4000-8000-000000000000")
      .set("Authorization", `Bearer ${talent.accessToken}`);
    expect(res.status).toBe(404);
  });
});

describe("PATCH /v1/contracts/update/:contractId (OCC + state machine)", () => {
  it("performs a legal transition Proposal → Active", async () => {
    const res = await request(app)
      .patch(`/v1/contracts/update/${contract1}`)
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .set("If-Match", "1")
      .send({ status: "Active" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "Active", version: 2 });
  });

  it("409 on an illegal transition", async () => {
    // From Active, → Proposal is not allowed.
    const res = await request(app)
      .patch(`/v1/contracts/update/${contract1}`)
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .set("If-Match", "2")
      .send({ status: "Proposal" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
  });

  it("412 on a stale If-Match with currentVersion", async () => {
    const res = await request(app)
      .patch(`/v1/contracts/update/${contract1}`)
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .set("If-Match", "1") // stale (now v2)
      .send({ price: "1234" });
    expect(res.status).toBe(412);
    expect(res.body.error.currentVersion).toBe(2);
  });

  it("428 when If-Match is missing", async () => {
    const res = await request(app)
      .patch(`/v1/contracts/update/${contract1}`)
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .send({ price: "1" });
    expect(res.status).toBe(428);
  });

  it("403 for an outsider", async () => {
    const res = await request(app)
      .patch(`/v1/contracts/update/${contract1}`)
      .set("Authorization", `Bearer ${outsider.accessToken}`)
      .set("If-Match", "2")
      .send({ price: "1" });
    expect(res.status).toBe(403);
  });
});

describe("DELETE /v1/contracts/delete/:contractId", () => {
  it("412 on a stale If-Match", async () => {
    const res = await request(app)
      .delete(`/v1/contracts/delete/${contract1}`)
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .set("If-Match", "1");
    expect(res.status).toBe(412);
    expect(res.body.error.currentVersion).toBe(2);
  });

  it("403 for an outsider", async () => {
    const res = await request(app)
      .delete(`/v1/contracts/delete/${contract1}`)
      .set("Authorization", `Bearer ${outsider.accessToken}`)
      .set("If-Match", "2");
    expect(res.status).toBe(403);
  });
});
