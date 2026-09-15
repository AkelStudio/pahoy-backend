import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { prisma } from "@pahoy/db";
import { defaultProbes } from "../routes/probes.js";

const app = createApp({ probes: defaultProbes() });

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
let email = "";
const password = "password123";

beforeAll(async () => {
  // Ensure DB reachable and migrations applied (dev container).
  await prisma.$queryRaw`SELECT 1`;
  email = `auth-${uniq()}@example.com`;
});

afterAll(async () => {
  // Cleanup users created by tests. User.profile is NOT cascade-deleted
  // (onDelete: Restrict), so delete the child rows in FK-safe order.
  const users = await prisma.user.findMany({
    where: { email: { startsWith: "auth-" } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  if (ids.length > 0) {
    await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
    // Profile cascades to ClientProfile + TalentProfile (both onDelete: Cascade).
    await prisma.profile.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.$disconnect();
});

describe("POST /v1/auth/register", () => {
  it("creates user + profile + clientProfile + talentProfile atomically → 201 tokens", async () => {
    const res = await request(app)
      .post("/v1/auth/register")
      .send({
        username: `user-${uniq()}`,
        email,
        password,
        passwordConfirm: password,
      });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
      user: {
        id: expect.any(String),
        username: expect.any(String),
        email,
        isStaff: false,
        isActive: true,
        version: 1,
      },
    });
    // passwordHash must never be returned
    expect(JSON.stringify(res.body)).not.toContain("passwordHash");
    expect(res.body.user).not.toHaveProperty("passwordHash");

    // Verify all four rows exist
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: user.id } });
    await prisma.clientProfile.findUniqueOrThrow({ where: { profileId: profile.id } });
    await prisma.talentProfile.findUniqueOrThrow({ where: { profileId: profile.id } });

    // Refresh token persisted hashed — not the raw value
    const refresh = await prisma.refreshToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(refresh.tokenHash).not.toBe(res.body.refreshToken);
    expect(refresh.tokenHash).toHaveLength(64);
  });

  it("rejects mismatched passwordConfirm → 422", async () => {
    const res = await request(app)
      .post("/v1/auth/register")
      .send({
        username: `dup-${uniq()}`,
        email: `x-${uniq()}@example.com`,
        password,
        passwordConfirm: "different",
      });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects duplicate email → 409", async () => {
    const res = await request(app)
      .post("/v1/auth/register")
      .send({
        username: `dup2-${uniq()}`,
        email,
        password,
        passwordConfirm: password,
      });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
  });
});

describe("POST /v1/auth/login", () => {
  it("returns tokens for valid credentials", async () => {
    const res = await request(app).post("/v1/auth/login").send({ email, password });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
      user: { email, isActive: true },
    });
  });

  it("returns 401 for wrong password", async () => {
    const res = await request(app).post("/v1/auth/login").send({ email, password: "wrongpass1" });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });

  it("returns 401 for unknown email", async () => {
    const res = await request(app).post("/v1/auth/login").send({ email: "nobody@example.com", password });
    expect(res.status).toBe(401);
  });

  it("returns 401 for an inactive account", async () => {
    const inactiveEmail = `inactive-${uniq()}@example.com`;
    await prisma.user.create({
      data: {
        username: `inactive-${uniq()}`,
        email: inactiveEmail,
        passwordHash: await (await import("argon2")).hash("password123"),
        isActive: false,
      },
    });
    const res = await request(app)
      .post("/v1/auth/login")
      .send({ email: inactiveEmail, password: "password123" });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });
});

describe("GET /v1/auth/user", () => {
  it("returns the authenticated user with a valid token", async () => {
    const login = await request(app).post("/v1/auth/login").send({ email, password });
    const token = login.body.accessToken as string;

    const res = await request(app).get("/v1/auth/user").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ email, isActive: true });
    expect(res.body).not.toHaveProperty("passwordHash");
    expect(res.body).not.toHaveProperty("isAnonymous");
  });

  it("returns 401 without a token", async () => {
    const res = await request(app).get("/v1/auth/user");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });

  it("returns 401 with an invalid token", async () => {
    const res = await request(app).get("/v1/auth/user").set("Authorization", "Bearer not-a-jwt");
    expect(res.status).toBe(401);
  });
});
