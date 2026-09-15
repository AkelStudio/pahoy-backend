import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import speakeasy from "speakeasy";
import { createApp } from "../app.js";
import { prisma } from "@pahoy/db";
import { defaultProbes } from "../routes/probes.js";

/**
 * Regression guard: auth responses must expose ONLY the client-facing fields.
 * `issueTokenPair` historically also returned `rawRefresh`/`refreshHash`, which
 * leaked into responses built by spreading the token pair (ADR 0010).
 */
const app = createApp({ probes: defaultProbes() });
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const password = "password123";
const emails: string[] = [];

const AUTH_RESPONSE_KEYS = ["accessToken", "refreshToken", "user"];
const USER_KEYS = ["createdAt", "email", "id", "isActive", "isStaff", "location", "username", "version"];
const INTERNAL_KEYS = [
  "rawRefresh",
  "refreshHash",
  "tokenHash",
  "passwordHash",
  "isAnonymous",
  "secretEncrypted",
];

function expectNoInternalFields(body: unknown): void {
  const json = JSON.stringify(body);
  for (const key of INTERNAL_KEYS) {
    expect(json).not.toContain(key);
  }
}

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
  return { email, body: res.body as Record<string, unknown> };
}

afterAll(async () => {
  const users = await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  if (ids.length > 0) {
    await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.totpCredential.deleteMany({ where: { userId: { in: ids } } });
    await prisma.recoveryCode.deleteMany({ where: { userId: { in: ids } } });
    await prisma.profile.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.$disconnect();
});

describe("auth response shapes (no internal field leaks)", () => {
  let account: { email: string; accessToken: string; refreshToken: string; body: Record<string, unknown> };

  beforeAll(async () => {
    const reg = await register("shape");
    account = {
      email: reg.email,
      accessToken: reg.body.accessToken as string,
      refreshToken: reg.body.refreshToken as string,
      body: reg.body,
    };
  });

  it("register returns exactly { accessToken, refreshToken, user }", () => {
    expect(Object.keys(account.body).sort()).toEqual(AUTH_RESPONSE_KEYS);
    expectNoInternalFields(account.body);
  });

  it("login (no 2FA) returns exactly { accessToken, refreshToken, user }", async () => {
    const res = await request(app).post("/v1/auth/login").send({ email: account.email, password });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(AUTH_RESPONSE_KEYS);
    expectNoInternalFields(res.body);
  });

  it("refresh returns exactly { accessToken, refreshToken, user }", async () => {
    const res = await request(app).post("/v1/auth/refresh").send({ refreshToken: account.refreshToken });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(AUTH_RESPONSE_KEYS);
    expectNoInternalFields(res.body);
  });

  it("the user object exposes only public fields", () => {
    expect(Object.keys(account.body.user as object).sort()).toEqual(USER_KEYS);
  });
});

describe("2FA verify response shape", () => {
  it("totp/verify returns exactly { accessToken, refreshToken, user }", async () => {
    const reg = await register("shape2fa");
    const accessToken = reg.body.accessToken as string;

    const setup = await request(app)
      .post("/v1/auth/totp/setup")
      .set("Authorization", `Bearer ${accessToken}`);
    const secret = setup.body.secret as string;
    const code = speakeasy.totp({ secret, encoding: "base32" });
    await request(app)
      .post("/v1/auth/totp/confirm")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ code });

    const login = await request(app).post("/v1/auth/login").send({ email: reg.email, password });
    expect(login.body).toMatchObject({ requires2fa: true });

    const res = await request(app)
      .post("/v1/auth/totp/verify")
      .send({
        tempToken: login.body.tempToken as string,
        code: speakeasy.totp({ secret, encoding: "base32" }),
      });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(AUTH_RESPONSE_KEYS);
    expectNoInternalFields(res.body);
  });
});
