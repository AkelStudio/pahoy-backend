import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { prisma } from "@pahoy/db";
import { defaultProbes } from "../routes/probes.js";
import { ANONYMOUS_USER_ID } from "@pahoy/shared";

const app = createApp({ probes: defaultProbes() });
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

const email = () => `account-${uniq()}@example.com`;
const password = "password123";

async function registerUser(username: string) {
  const res = await request(app).post("/v1/auth/register").send({
    username,
    email: email(),
    password,
    passwordConfirm: password,
  });
  expect(res.status).toBe(201);
  return res.body as {
    accessToken: string;
    refreshToken: string;
    user: { id: string; email: string; version: number };
  };
}

async function cleanup(emails: string[]) {
  const users = await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  if (ids.length > 0) {
    await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.profile.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
}

describe("POST /v1/auth/change-email", () => {
  let account: Awaited<ReturnType<typeof registerUser>>;
  let newEmail: string;

  beforeAll(async () => {
    account = await registerUser(`ce-${uniq()}`);
    newEmail = `ce-new-${uniq()}@example.com`;
  });

  afterAll(async () => {
    await cleanup([account.user.email, newEmail]);
  });

  it("changes email with correct password → 200", async () => {
    const res = await request(app)
      .post("/v1/auth/change-email")
      .set("Authorization", `Bearer ${account.accessToken}`)
      .send({ password, newEmail, newEmailConfirm: newEmail });
    expect(res.status).toBe(200);
    expect(res.body.email).toBe(newEmail);

    const db = await prisma.user.findUniqueOrThrow({ where: { id: account.user.id } });
    expect(db.email).toBe(newEmail);
  });

  it("returns 401 with wrong password", async () => {
    const res = await request(app)
      .post("/v1/auth/change-email")
      .set("Authorization", `Bearer ${account.accessToken}`)
      .send({ password: "wrongpass1", newEmail: "x@y.com", newEmailConfirm: "x@y.com" });
    expect(res.status).toBe(401);
  });
});

describe("POST /v1/auth/change-password", () => {
  let account: Awaited<ReturnType<typeof registerUser>>;
  let newPassword: string;

  beforeAll(async () => {
    account = await registerUser(`cp-${uniq()}`);
    newPassword = "brandnewpass9";
  });

  afterAll(async () => {
    await cleanup([account.user.email]);
  });

  it("changes password and revokes all refresh tokens (sessions)", async () => {
    const res = await request(app)
      .post("/v1/auth/change-password")
      .set("Authorization", `Bearer ${account.accessToken}`)
      .send({ currentPassword: password, newPassword, newPasswordConfirm: newPassword });
    expect(res.status).toBe(204);

    // The old refresh token is revoked → can't refresh.
    const refreshRes = await request(app)
      .post("/v1/auth/refresh")
      .send({ refreshToken: account.refreshToken });
    expect(refreshRes.status).toBe(401);

    // New password works for login.
    const loginRes = await request(app)
      .post("/v1/auth/login")
      .send({ email: account.user.email, password: newPassword });
    expect(loginRes.status).toBe(200);
  });
});

describe("POST /v1/auth/delete-account (anonymize)", () => {
  it("reassigns messages to ANONYMOUS_USER_ID, nulls contract client, retains profile, 204", async () => {
    const account = await registerUser(`da-${uniq()}`);

    // Create a second user to own a gig + host a room so we can build a message.
    const owner = await registerUser(`da-owner-${uniq()}`);
    const ownerProfile = await prisma.profile.findUniqueOrThrow({ where: { userId: owner.user.id } });
    const talent = await prisma.talentProfile.findUniqueOrThrow({ where: { profileId: ownerProfile.id } });
    const gig = await prisma.gig.create({
      data: {
        talentId: talent.id,
        name: "Anonymize test gig",
        description: "x",
        price: 100,
        priceType: "Fixed",
      },
    });

    // A contract with account.user as the client.
    const contract = await prisma.contract.create({
      data: { gigId: gig.id, clientId: account.user.id, priceType: "Fixed", status: "Active" },
    });

    // A room between owner and account.user, with a message from account.user.
    const room = await prisma.chatRoom.create({
      data: { name: "room", gigId: gig.id, clientUserId: account.user.id },
    });
    await prisma.chatRoomParticipant.create({ data: { roomId: room.id, userId: owner.user.id } });
    await prisma.chatRoomParticipant.create({ data: { roomId: room.id, userId: account.user.id } });
    const message = await prisma.message.create({
      data: { messageId: crypto.randomUUID(), roomId: room.id, senderId: account.user.id, content: "hello" },
    });

    const res = await request(app)
      .post("/v1/auth/delete-account")
      .set("Authorization", `Bearer ${account.accessToken}`)
      .send({ password });
    expect(res.status).toBe(204);

    // Message reassigned to the anonymous replacement user.
    const msg = await prisma.message.findUniqueOrThrow({ where: { id: message.id } });
    expect(msg.senderId).toBe(ANONYMOUS_USER_ID);

    // Contract client nulled.
    const con = await prisma.contract.findUniqueOrThrow({ where: { id: contract.id } });
    expect(con.clientId).toBeNull();

    // User anonymized: inactive, anonymous, PII scrubbed, profile retained.
    const user = await prisma.user.findUniqueOrThrow({ where: { id: account.user.id } });
    expect(user.isAnonymous).toBe(true);
    expect(user.isActive).toBe(false);
    expect(user.email).toBe(`deleted+${account.user.id}@anon.local`);
    expect(user.passwordHash).toBe("!");
    const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: account.user.id } });
    expect(profile.id).toBeTruthy();

    // Cleanup the supporting rows.
    await prisma.message.deleteMany({ where: { roomId: room.id } });
    await prisma.chatRoomParticipant.deleteMany({ where: { roomId: room.id } });
    await prisma.chatRoom.delete({ where: { id: room.id } });
    await prisma.contract.delete({ where: { id: contract.id } });
    await prisma.gig.delete({ where: { id: gig.id } });
    await cleanup([account.user.email, owner.user.email]);
  });
});

describe("PATCH /v1/auth/update-location (OCC)", () => {
  let account: Awaited<ReturnType<typeof registerUser>>;

  beforeAll(async () => {
    account = await registerUser(`ul-${uniq()}`);
  });

  afterAll(async () => {
    await cleanup([account.user.email]);
  });

  it("updates location with correct If-Match → returns User + ETag", async () => {
    const res = await request(app)
      .patch("/v1/auth/update-location")
      .set("Authorization", `Bearer ${account.accessToken}`)
      .set("If-Match", String(account.user.version))
      .send({ latitude: 19.4326, longitude: -99.1332 });
    expect(res.status).toBe(200);
    expect(res.body.version).toBe(account.user.version + 1);
    expect(res.headers.etag).toBe(`v${account.user.version + 1}`);
    // Regression: the response must expose the stored location as [lon, lat]
    // (previously `toUserResponse` hardcoded `location: null`).
    expect(res.body.location).toEqual([-99.1332, 19.4326]);

    // Location written as PostGIS geometry — verify via raw query.
    const locRows = await prisma.$queryRaw<Array<{ hasLoc: boolean }>>`
      SELECT ST_X("location") IS NOT NULL AS "hasLoc" FROM "User" WHERE id = ${account.user.id}
    `;
    expect(locRows[0]?.hasLoc).toBe(true);

    // Reads agree with the write: GET /auth/user and login both return it.
    const me = await request(app).get("/v1/auth/user").set("Authorization", `Bearer ${account.accessToken}`);
    expect(me.body.location).toEqual([-99.1332, 19.4326]);

    const login = await request(app).post("/v1/auth/login").send({ email: account.user.email, password });
    expect(login.body.user.location).toEqual([-99.1332, 19.4326]);
  });

  it("returns 428 when If-Match is missing", async () => {
    const res = await request(app)
      .patch("/v1/auth/update-location")
      .set("Authorization", `Bearer ${account.accessToken}`)
      .send({ latitude: 19.4, longitude: -99.1 });
    expect(res.status).toBe(428);
  });

  it("returns 412 PreconditionFailed with currentVersion on stale If-Match", async () => {
    const res = await request(app)
      .patch("/v1/auth/update-location")
      .set("Authorization", `Bearer ${account.accessToken}`)
      .set("If-Match", String(account.user.version)) // stale after first update
      .send({ latitude: 19.5, longitude: -99.2 });
    expect(res.status).toBe(412);
    expect(res.body.error.currentVersion).toBe(account.user.version + 1);
  });
});
