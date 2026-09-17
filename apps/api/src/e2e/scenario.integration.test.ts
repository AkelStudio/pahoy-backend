import { afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { prisma } from "@pahoy/db";
import { defaultProbes } from "../routes/probes.js";

const app = createApp({ probes: defaultProbes() });
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const password = "password123";
const emails: string[] = [];

async function register(prefix: string) {
  const email = `${prefix}-${uniq()}${emails.length}@example.com`;
  emails.push(email);
  const res = await request(app)
    .post("/v1/auth/register")
    .send({
      username: `${prefix}-${uniq()}${emails.length}`,
      email,
      password,
      passwordConfirm: password,
    });
  expect(res.status).toBe(201);
  return {
    accessToken: res.body.accessToken as string,
    userId: res.body.user.id as string,
    email,
  };
}

afterAll(async () => {
  const users = await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  if (ids.length > 0) {
    const rooms = await prisma.chatRoom.findMany({
      where: { gig: { talent: { profile: { userId: { in: ids } } } } },
      select: { id: true },
    });
    const roomIds = rooms.map((r) => r.id);
    await prisma.message.deleteMany({ where: { roomId: { in: roomIds } } });
    await prisma.contract.deleteMany({ where: { gig: { talent: { profile: { userId: { in: ids } } } } } });
    await prisma.chatRoom.deleteMany({ where: { id: { in: roomIds } } });
    await prisma.idempotencyKey.deleteMany({ where: { userId: { in: ids } } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.gig.deleteMany({ where: { talent: { profile: { userId: { in: ids } } } } });
    await prisma.profile.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.$disconnect();
});

describe("end-to-end marketplace journey", () => {
  it("runs register → profile → skill → gig → contract → accept → review → chat with the documented invariants", async () => {
    // --- Talent onboards, publishes a skill + gig, and sets a location ---
    const talent = await register("e2e-talent");

    const onboard = await request(app)
      .patch("/v1/profile/update")
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .set("If-Match", "1")
      .send({
        firstName: "Tina",
        lastName: "Talent",
        birthDate: "1990-01-01",
        documentId: "DOC1",
        bio: "Designer",
      });
    expect(onboard.status).toBe(200);
    expect(onboard.body).toMatchObject({ onboardingComplete: true, version: 2 });
    const profileVersion = onboard.body.version as number;

    // OCC: a stale edit is rejected with the current version.
    const stale = await request(app)
      .patch("/v1/profile/update")
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .set("If-Match", String(profileVersion - 1))
      .send({ bio: "stale" });
    expect(stale.status).toBe(412);
    expect(stale.body.error).toMatchObject({ code: "PRECONDITION_FAILED", currentVersion: profileVersion });

    const skill = await request(app)
      .post("/v1/skills/create")
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .send({ name: "Illustration", description: "digital art", proficiency: 4, years: 3 });
    expect(skill.status).toBe(201);

    const gig = await request(app)
      .post("/v1/gigs/create")
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .send({
        name: "Logo package",
        description: "3 concepts",
        price: "1500",
        priceType: "Fixed",
        currency: "USD",
        tags: ["design"],
      });
    expect(gig.status).toBe(201);
    expect(gig.body.price).toBe("1500");

    const loc = await request(app)
      .patch("/v1/auth/update-location")
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .set("If-Match", "1")
      .send({ latitude: 19.4326, longitude: -99.1332 });
    expect(loc.status).toBe(200);

    // Talent is discoverable by distance search (non-anonymous).
    const search = await request(app)
      .get("/v1/talents/search?latitude=19.4326&longitude=-99.1332&radiusMeters=5000")
      .set("Authorization", `Bearer ${talent.accessToken}`);
    expect(search.status).toBe(200);
    const talentIds = search.body.data.map((t: { id: string }) => t.id);
    expect(talentIds).toContain(skill.body.talentId);

    // --- Client creates (idempotently) and accepts a contract ---
    const client = await register("e2e-client");
    const idemKey = `e2e-${uniq()}`;
    const contractA = await request(app)
      .post("/v1/contracts/create")
      .set("Authorization", `Bearer ${client.accessToken}`)
      .set("Idempotency-Key", idemKey)
      .send({ gig: gig.body.id });
    expect(contractA.status).toBe(201);
    expect(contractA.body).toMatchObject({ status: "Proposal", clientId: null, price: "1500" });

    const contractReplay = await request(app)
      .post("/v1/contracts/create")
      .set("Authorization", `Bearer ${client.accessToken}`)
      .set("Idempotency-Key", idemKey)
      .send({ gig: gig.body.id });
    expect(contractReplay.status).toBe(201);
    expect(contractReplay.body.id).toBe(contractA.body.id); // idempotent replay

    const accepted = await request(app)
      .patch(`/v1/contracts/accept/${contractA.body.id}`)
      .set("Authorization", `Bearer ${client.accessToken}`)
      .set("If-Match", "1")
      .send({});
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ status: "Active", clientId: client.userId, version: 2 });

    // A second accept is rejected (already claimed).
    const secondAccept = await request(app)
      .patch(`/v1/contracts/accept/${contractA.body.id}`)
      .set("Authorization", `Bearer ${client.accessToken}`)
      .set("If-Match", "1")
      .send({});
    expect([409, 412]).toContain(secondAccept.status);

    // --- Reviews are side-scoped ---
    const review = await prisma.contractCrossReview.findUniqueOrThrow({
      where: { contractId: contractA.body.id },
    });
    const clientReview = await request(app)
      .patch(`/v1/reviews/update/${review.id}`)
      .set("Authorization", `Bearer ${client.accessToken}`)
      .set("If-Match", String(review.version))
      .send({ clientReview: "Great work", clientSatisfaction: 5 });
    expect(clientReview.status).toBe(200);

    const clientWritingTalentSide = await request(app)
      .patch(`/v1/reviews/update/${review.id}`)
      .set("Authorization", `Bearer ${client.accessToken}`)
      .set("If-Match", String(clientReview.body.version))
      .send({ talentSatisfaction: 1 });
    expect(clientWritingTalentSide.status).toBe(403);

    // --- Chat: idempotent room + deduped message ---
    const room = await request(app)
      .post("/v1/chat/rooms/create")
      .set("Authorization", `Bearer ${client.accessToken}`)
      .send({ gig: gig.body.id });
    expect(room.status).toBe(201);

    const roomReplay = await request(app)
      .post("/v1/chat/rooms/create")
      .set("Authorization", `Bearer ${client.accessToken}`)
      .send({ gig: gig.body.id });
    expect(roomReplay.status).toBe(200);
    expect(roomReplay.body.id).toBe(room.body.id); // one room per pair

    const messageId = crypto.randomUUID();
    const message = await request(app)
      .post(`/v1/chat/rooms/${room.body.id}/messages`)
      .set("Authorization", `Bearer ${client.accessToken}`)
      .send({ content: "Hello!", messageId });
    expect(message.status).toBe(201);

    const messageReplay = await request(app)
      .post(`/v1/chat/rooms/${room.body.id}/messages`)
      .set("Authorization", `Bearer ${client.accessToken}`)
      .send({ content: "Hello!", messageId });
    expect(messageReplay.status).toBe(200);
    expect(messageReplay.body.id).toBe(message.body.id); // messageId dedupe

    const messages = await request(app)
      .get(`/v1/chat/rooms/${room.body.id}/messages`)
      .set("Authorization", `Bearer ${talent.accessToken}`);
    expect(messages.status).toBe(200);
    expect(messages.body.meta).toHaveProperty("nextCursor");
    expect(messages.body.data.map((m: { id: string }) => m.id)).toContain(message.body.id);

    // --- Collection envelopes + error envelope ---
    const contracts = await request(app)
      .get("/v1/contracts/list")
      .set("Authorization", `Bearer ${client.accessToken}`);
    expect(contracts.status).toBe(200);
    expect(contracts.body.meta).toMatchObject({
      page: 1,
      pageSize: expect.any(Number),
      total: expect.any(Number),
      totalPages: expect.any(Number),
    });

    const gigs = await request(app)
      .get("/v1/gigs/my-gigs")
      .set("Authorization", `Bearer ${talent.accessToken}`);
    expect(gigs.body.meta).toHaveProperty("totalPages");

    // Access control: an outsider cannot read the contract.
    const outsider = await register("e2e-outsider");
    const forbidden = await request(app)
      .get(`/v1/contracts/retrieve/${contractA.body.id}`)
      .set("Authorization", `Bearer ${outsider.accessToken}`);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error).toMatchObject({ code: "FORBIDDEN", requestId: expect.any(String) });
  });
});
