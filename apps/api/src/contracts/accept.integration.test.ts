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
let clientA: Account;
let clientB: Account;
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

async function createGig(): Promise<string> {
  const res = await request(app)
    .post("/v1/gigs/create")
    .set("Authorization", `Bearer ${talent.accessToken}`)
    .send({ name: "Accept Gig", description: "d", price: "1000", priceType: "Fixed", currency: "USD" });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function createProposal(gig: string): Promise<string> {
  const res = await request(app)
    .post("/v1/contracts/create")
    .set("Authorization", `Bearer ${clientA.accessToken}`)
    .send({ gig });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

function accept(account: Account, contractId: string, ifMatch: string, key?: string) {
  let req = request(app)
    .patch(`/v1/contracts/accept/${contractId}`)
    .set("Authorization", `Bearer ${account.accessToken}`)
    .set("If-Match", ifMatch);
  if (key) req = req.set("Idempotency-Key", key);
  return req.send({});
}

beforeAll(async () => {
  talent = await register("acc-talent");
  clientA = await register("acc-client-a");
  clientB = await register("acc-client-b");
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

describe("PATCH /v1/contracts/accept/:contractId", () => {
  it("assigns the client, Proposal → Active, and creates the cross-review", async () => {
    const gig = await createGig();
    const contractId = await createProposal(gig);

    const res = await accept(clientA, contractId, "1");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: contractId,
      clientId: clientA.userId,
      status: "Active",
      version: 2,
    });
    expect(res.headers.etag).toBe("v2");
    expectNoInternalFields(res.body);

    const review = await prisma.contractCrossReview.findUnique({ where: { contractId } });
    expect(review).not.toBeNull();
  });

  it("403 when the talent tries to accept their own gig's contract", async () => {
    const gig = await createGig();
    const contractId = await createProposal(gig);
    const res = await accept(talent, contractId, "1");
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
  });

  it("412 on a stale If-Match", async () => {
    const gig = await createGig();
    const contractId = await createProposal(gig);
    // Bump the version first (accept), then retry with the old version.
    await accept(clientA, contractId, "1");
    const res = await accept(clientB, contractId, "1");
    expect(res.status).toBe(412);
    expect(res.body.error.currentVersion).toBe(2);
  });

  it("409 when accepting an already-active contract with the current version", async () => {
    const gig = await createGig();
    const contractId = await createProposal(gig);
    await accept(clientA, contractId, "1");
    // Same version=2 now matches no (Proposal, clientId null) row → 409.
    const res = await accept(clientB, contractId, "2");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
  });

  it("428 when If-Match is missing", async () => {
    const gig = await createGig();
    const contractId = await createProposal(gig);
    const res = await request(app)
      .patch(`/v1/contracts/accept/${contractId}`)
      .set("Authorization", `Bearer ${clientA.accessToken}`)
      .send({});
    expect(res.status).toBe(428);
  });

  it("404 for an unknown contract", async () => {
    const res = await accept(clientA, "00000000-0000-4000-8000-000000000000", "1");
    expect(res.status).toBe(404);
  });
});

describe("PATCH /v1/contracts/accept/:contractId — concurrency", () => {
  it("two clients accepting concurrently → exactly one 200, the other 409/412", async () => {
    const gig = await createGig();
    const contractId = await createProposal(gig);

    const [a, b] = await Promise.all([accept(clientA, contractId, "1"), accept(clientB, contractId, "1")]);

    const statuses = [a.status, b.status].sort();
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect([409, 412]).toContain(statuses.find((s) => s !== 200));

    // Exactly one client is assigned; status Active; cross-review exists.
    const contract = await prisma.contract.findUniqueOrThrow({ where: { id: contractId } });
    expect(contract.status).toBe("Active");
    expect([clientA.userId, clientB.userId]).toContain(contract.clientId);
    const review = await prisma.contractCrossReview.findUnique({ where: { contractId } });
    expect(review).not.toBeNull();
  });
});

describe("PATCH /v1/contracts/accept/:contractId — Idempotency-Key", () => {
  it("replays the same accepted response for a repeated key + body", async () => {
    const gig = await createGig();
    const contractId = await createProposal(gig);
    const key = `acc-idem-${uniq()}`;

    const first = await accept(clientA, contractId, "1", key);
    expect(first.status).toBe(200);
    const second = await accept(clientA, contractId, "1", key);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
  });
});

describe("PATCH /v1/contracts/accept/:contractId — atomicity", () => {
  it("rolls back the Active claim when the lifecycle record cannot be created", async () => {
    const gig = await createGig();
    const contractId = await createProposal(gig);

    // Simulate an inconsistent prior state: a cross-review already exists, so
    // the in-transaction create hits the unique constraint.
    await prisma.contractCrossReview.create({ data: { contractId } });

    const res = await accept(clientA, contractId, "1");
    expect(res.status).toBe(409);

    // The claim was rolled back together with the failed review create.
    const contract = await prisma.contract.findUniqueOrThrow({ where: { id: contractId } });
    expect(contract.status).toBe("Proposal");
    expect(contract.version).toBe(1);
    expect(contract.clientId).toBeNull();
  });
});
