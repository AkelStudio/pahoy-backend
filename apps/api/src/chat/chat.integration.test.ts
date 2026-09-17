import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { prisma } from "@pahoy/db";
import { defaultProbes } from "../routes/probes.js";
import { expectNoInternalFields } from "../test/response-hygiene.js";

const app = createApp({ probes: defaultProbes() });
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const password = "password123";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Account = { accessToken: string; userId: string; email: string };
let talent: Account;
let client: Account;
let outsider: Account;
let gigId = "";
let otherGigId = "";
let otherContractId = "";
let contractId = "";
let roomId = "";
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

async function createGig(owner: Account, name: string): Promise<string> {
  const res = await request(app)
    .post("/v1/gigs/create")
    .set("Authorization", `Bearer ${owner.accessToken}`)
    .send({ name, description: "d", price: "100", priceType: "Fixed", currency: "USD" });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function createContract(account: Account, gig: string): Promise<string> {
  const res = await request(app)
    .post("/v1/contracts/create")
    .set("Authorization", `Bearer ${account.accessToken}`)
    .send({ gig });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function sendMessage(account: Account, room: string, body: Record<string, unknown>, key?: string) {
  let req = request(app)
    .post(`/v1/chat/rooms/${room}/messages`)
    .set("Authorization", `Bearer ${account.accessToken}`);
  if (key) req = req.set("Idempotency-Key", key);
  return req.send(body);
}

beforeAll(async () => {
  talent = await register("chat-talent");
  client = await register("chat-client");
  outsider = await register("chat-outsider");

  gigId = await createGig(talent, "Chat Gig");
  otherGigId = await createGig(talent, "Other Gig");
  contractId = await createContract(client, gigId);
  otherContractId = await createContract(client, otherGigId);
});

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

describe("POST /v1/chat/rooms/create", () => {
  it("creates a room for the Gig+client pair with both participants (201)", async () => {
    const res = await request(app)
      .post("/v1/chat/rooms/create")
      .set("Authorization", `Bearer ${client.accessToken}`)
      .send({ gig: gigId });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ gigId, clientUserId: client.userId, isActive: true });
    expectNoInternalFields(res.body);
    roomId = res.body.id;

    const participants = await prisma.chatRoomParticipant.findMany({ where: { roomId } });
    expect(participants.map((p) => p.userId).sort()).toEqual([client.userId, talent.userId].sort());
  });

  it("returns the existing room on repeat (200, same room) — idempotent per pair", async () => {
    const res = await request(app)
      .post("/v1/chat/rooms/create")
      .set("Authorization", `Bearer ${client.accessToken}`)
      .send({ gig: gigId });
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(roomId);

    const count = await prisma.chatRoom.count({ where: { gigId, clientUserId: client.userId } });
    expect(count).toBe(1);
  });

  it("talent cannot create a room for their own gig → 403", async () => {
    const res = await request(app)
      .post("/v1/chat/rooms/create")
      .set("Authorization", `Bearer ${talent.accessToken}`)
      .send({ gig: gigId });
    expect(res.status).toBe(403);
  });

  it("404 for an unknown gig", async () => {
    const res = await request(app)
      .post("/v1/chat/rooms/create")
      .set("Authorization", `Bearer ${client.accessToken}`)
      .send({ gig: "00000000-0000-4000-8000-000000000000" });
    expect(res.status).toBe(404);
  });
});

describe("GET /v1/chat/rooms", () => {
  it("lists the caller's rooms (client + talent), not the outsider's", async () => {
    const asClient = await request(app)
      .get("/v1/chat/rooms")
      .set("Authorization", `Bearer ${client.accessToken}`);
    expect(asClient.status).toBe(200);
    expect(asClient.body.data.map((r: { id: string }) => r.id)).toContain(roomId);
    expectNoInternalFields(asClient.body);

    const asTalent = await request(app)
      .get("/v1/chat/rooms")
      .set("Authorization", `Bearer ${talent.accessToken}`);
    expect(asTalent.body.data.map((r: { id: string }) => r.id)).toContain(roomId);

    const asOutsider = await request(app)
      .get("/v1/chat/rooms")
      .set("Authorization", `Bearer ${outsider.accessToken}`);
    expect(asOutsider.body.data.map((r: { id: string }) => r.id)).not.toContain(roomId);
  });
});

describe("POST /v1/chat/rooms/:roomId/messages", () => {
  it("sends a message; sender is server-derived (201)", async () => {
    const res = await sendMessage(client, roomId, { content: "hello" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      roomId,
      senderId: client.userId,
      senderUsername: expect.any(String),
      content: "hello",
      contractId: null,
    });
    expectNoInternalFields(res.body);
  });

  it("validates content length → 422", async () => {
    const res = await sendMessage(client, roomId, { content: "" });
    expect(res.status).toBe(422);
  });

  it("rejects a contract that does not belong to the room's gig → 422", async () => {
    const res = await sendMessage(client, roomId, { content: "wrong contract", contract: otherContractId });
    expect(res.status).toBe(422);
    expect(res.body.error.details.contract).toBeDefined();
  });

  it("accepts a contract belonging to the room's gig", async () => {
    const res = await sendMessage(client, roomId, { content: "with contract", contract: contractId });
    expect(res.status).toBe(201);
    expect(res.body.contractId).toBe(contractId);
  });

  it("enforces membership → 403 for an outsider", async () => {
    const res = await sendMessage(outsider, roomId, { content: "intruder" });
    expect(res.status).toBe(403);
  });

  it("dedupes by messageId — repeated id is not double-inserted", async () => {
    const messageId = crypto.randomUUID();
    const first = await sendMessage(client, roomId, { content: "dedupe me", messageId });
    expect(first.status).toBe(201);
    const second = await sendMessage(client, roomId, { content: "dedupe me", messageId });
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);

    const count = await prisma.message.count({ where: { messageId } });
    expect(count).toBe(1);
  });

  it("replays with Idempotency-Key", async () => {
    const key = `chat-idem-${uniq()}`;
    const first = await sendMessage(client, roomId, { content: "idem" }, key);
    expect(first.status).toBe(201);
    const second = await sendMessage(client, roomId, { content: "idem" }, key);
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
  });
});

describe("GET /v1/chat/rooms/:roomId/messages (afterId cursor)", () => {
  it("returns messages newest-first and paginates with afterId", async () => {
    // Dedicated room to keep ordering deterministic.
    const roomRes = await request(app)
      .post("/v1/chat/rooms/create")
      .set("Authorization", `Bearer ${client.accessToken}`)
      .send({ gig: otherGigId });
    expect([200, 201]).toContain(roomRes.status);
    const cursorRoom = roomRes.body.id as string;

    const sent: string[] = [];
    for (const c of ["m1", "m2", "m3"]) {
      const r = await sendMessage(client, cursorRoom, { content: c });
      expect(r.status).toBe(201);
      sent.push(r.body.id as string);
      await sleep(5); // ensure distinct createdAt
    }

    // Page 1 (size 2) → newest two, with a cursor.
    const page1 = await request(app)
      .get(`/v1/chat/rooms/${cursorRoom}/messages?pageSize=2`)
      .set("Authorization", `Bearer ${client.accessToken}`);
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.data[0].content).toBe("m3");
    expect(page1.body.data[1].content).toBe("m2");
    expect(page1.body.meta.nextCursor).toBe(sent[1]);
    expectNoInternalFields(page1.body);

    // Page 2 (afterId) → the remaining oldest message, cursor null.
    const page2 = await request(app)
      .get(`/v1/chat/rooms/${cursorRoom}/messages?pageSize=2&afterId=${page1.body.meta.nextCursor}`)
      .set("Authorization", `Bearer ${client.accessToken}`);
    expect(page2.status).toBe(200);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.data[0].content).toBe("m1");
    expect(page2.body.meta.nextCursor).toBeNull();
    expectNoInternalFields(page2.body);
  });

  it("403 for a non-participant", async () => {
    const res = await request(app)
      .get(`/v1/chat/rooms/${roomId}/messages`)
      .set("Authorization", `Bearer ${outsider.accessToken}`);
    expect(res.status).toBe(403);
  });
});
