import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { prisma } from "@pahoy/db";
import { defaultProbes } from "../routes/probes.js";
import { hashRefreshToken } from "./jwt.js";

const app = createApp({ probes: defaultProbes() });
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

let email = "";
const password = "password123";
let userId = "";
let familyId = "";

beforeAll(async () => {
  email = `refresh-${uniq()}@example.com`;
  const reg = await request(app)
    .post("/v1/auth/register")
    .send({
      username: `refresh-${uniq()}`,
      email,
      password,
      passwordConfirm: password,
    });
  expect(reg.status).toBe(201);
  userId = reg.body.user.id as string;
  const row = await prisma.refreshToken.findFirstOrThrow({ where: { userId } });
  familyId = row.familyId;
});

afterAll(async () => {
  const users = await prisma.user.findMany({
    where: { email: { startsWith: "refresh-" } },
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

async function login(): Promise<{ accessToken: string; refreshToken: string }> {
  const res = await request(app).post("/v1/auth/login").send({ email, password });
  expect(res.status).toBe(200);
  return res.body;
}

describe("POST /v1/auth/refresh — rotation", () => {
  it("rotates on success: old token revoked, new token active, same family", async () => {
    const { refreshToken } = await login();
    const oldHash = hashRefreshToken(refreshToken);

    const res = await request(app).post("/v1/auth/refresh").send({ refreshToken });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
      user: { email },
    });

    const old = await prisma.refreshToken.findUniqueOrThrow({ where: { tokenHash: oldHash } });
    expect(old.revokedAt).not.toBeNull();
    const newRow = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(res.body.refreshToken) },
    });
    expect(newRow.familyId).toBe(old.familyId);
    expect(newRow.rotatedFromId).toBe(old.id);
  });

  it("rejects an unknown refresh token → 401", async () => {
    const res = await request(app).post("/v1/auth/refresh").send({ refreshToken: "not-a-real-token" });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });
});

describe("POST /v1/auth/refresh — grace window (idempotent concurrent)", () => {
  it("concurrent refresh (Promise.all) does not revoke the family", async () => {
    const { refreshToken } = await login();

    const [r1, r2] = await Promise.all([
      request(app).post("/v1/auth/refresh").send({ refreshToken }),
      request(app).post("/v1/auth/refresh").send({ refreshToken }),
    ]);

    // Both succeed: the first rotates, the second (within grace) rotates the
    // replacement rather than revoking.
    expect([r1.status, r2.status]).toEqual([200, 200]);

    // Family must NOT be revoked.
    const activeInFamily = await prisma.refreshToken.findMany({
      where: { familyId, revokedAt: null },
    });
    expect(activeInFamily.length).toBeGreaterThan(0);
    // And the original token is revoked.
    const original = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(refreshToken) },
    });
    expect(original.revokedAt).not.toBeNull();
  });
});

describe("POST /v1/auth/refresh — reuse after grace revokes family", () => {
  it("reusing a superseded token after the grace window revokes the family → 401", async () => {
    // Use a small grace window by directly manipulating createdAt.
    const { refreshToken } = await login();
    const toRotate = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(refreshToken) },
    });

    // First rotation — the presented token becomes revoked, replacement created.
    const r1 = await request(app).post("/v1/auth/refresh").send({ refreshToken });
    expect(r1.status).toBe(200);
    const replacementHash = hashRefreshToken(r1.body.refreshToken);

    // Age the *revoked original* beyond the grace window (30s default).
    await prisma.refreshToken.update({
      where: { id: toRotate.id },
      data: { createdAt: new Date(Date.now() - 61_000) },
    });

    // Reuse the now-superseded (revoked, aged) token → reuse detected.
    const r2 = await request(app).post("/v1/auth/refresh").send({ refreshToken });
    expect(r2.status).toBe(401);
    expect(r2.body.error.code).toBe("UNAUTHORIZED");

    // The ENTIRE family is now revoked, including the replacement.
    const fam = await prisma.refreshToken.findMany({ where: { familyId: toRotate.familyId } });
    expect(fam.length).toBeGreaterThanOrEqual(2);
    expect(fam.every((row) => row.revokedAt !== null)).toBe(true);

    // And the replacement token no longer works.
    const r3 = await request(app).post("/v1/auth/refresh").send({ refreshToken: r1.body.refreshToken });
    expect(r3.status).toBe(401);
    void replacementHash;
  });
});

describe("POST /v1/auth/logout", () => {
  it("revokes the presented refresh token → 204", async () => {
    const { refreshToken } = await login();
    const res = await request(app).post("/v1/auth/logout").send({ refreshToken });
    expect(res.status).toBe(204);

    const row = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(refreshToken) },
    });
    expect(row.revokedAt).not.toBeNull();

    // The token can no longer be used to refresh.
    const refresh = await request(app).post("/v1/auth/refresh").send({ refreshToken });
    expect(refresh.status).toBe(401);
  });
});
