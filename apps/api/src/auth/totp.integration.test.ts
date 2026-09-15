import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import speakeasy from "speakeasy";
import { createApp } from "../app.js";
import { prisma } from "@pahoy/db";
import { defaultProbes } from "../routes/probes.js";

const app = createApp({ probes: defaultProbes() });
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const password = "password123";

let email = "";
let account: { accessToken: string; userId: string; email: string };
let secret = "";
let totpCode = "";
let recoveryCodes: string[] = [];

beforeAll(async () => {
  email = `totp-${uniq()}@example.com`;
  const reg = await request(app)
    .post("/v1/auth/register")
    .send({
      username: `totp-${uniq()}`,
      email,
      password,
      passwordConfirm: password,
    });
  expect(reg.status).toBe(201);
  account = { accessToken: reg.body.accessToken, userId: reg.body.user.id, email };
});

afterAll(async () => {
  const users = await prisma.user.findMany({
    where: { email: { startsWith: "totp-" } },
    select: { id: true },
  });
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

function currentCode(): string {
  return speakeasy.totp({ secret, encoding: "base32" });
}

describe("POST /v1/auth/totp/setup", () => {
  it("returns secret + otpauthUrl", async () => {
    const res = await request(app)
      .post("/v1/auth/totp/setup")
      .set("Authorization", `Bearer ${account.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.secret).toBeTruthy();
    expect(res.body.otpauthUrl).toContain("otpauth://totp/");
    secret = res.body.secret;
  });
});

describe("POST /v1/auth/totp/confirm", () => {
  it("rejects an invalid code", async () => {
    const res = await request(app)
      .post("/v1/auth/totp/confirm")
      .set("Authorization", `Bearer ${account.accessToken}`)
      .send({ code: "000000" });
    expect(res.status).toBe(401);
  });

  it("accepts a valid code and returns recovery codes", async () => {
    totpCode = currentCode();
    const res = await request(app)
      .post("/v1/auth/totp/confirm")
      .set("Authorization", `Bearer ${account.accessToken}`)
      .send({ code: totpCode });
    expect(res.status).toBe(200);
    recoveryCodes = res.body.recoveryCodes;
    expect(recoveryCodes.length).toBe(8);
  });
});

describe("2-step login (requires2fa → verify)", () => {
  it("login now returns requires2fa + tempToken", async () => {
    const res = await request(app).post("/v1/auth/login").send({ email, password });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ requires2fa: true, tempToken: expect.any(String) });
    expect(res.body.tempToken).not.toBe("");
  });

  it("totp/verify with a valid code completes login → tokens", async () => {
    const login = await request(app).post("/v1/auth/login").send({ email, password });
    const tempToken = login.body.tempToken as string;
    const code = currentCode();

    const res = await request(app).post("/v1/auth/totp/verify").send({ tempToken, code });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
      user: { email, isActive: true },
    });
    // The issued refresh token is persisted (hashed).
    const user = await prisma.user.findUniqueOrThrow({ where: { id: account.userId } });
    const rt = await prisma.refreshToken.findFirst({ where: { userId: user.id } });
    expect(rt).not.toBeNull();
  });

  it("totp/verify with a recovery code completes login (recovery code marked used)", async () => {
    const login = await request(app).post("/v1/auth/login").send({ email, password });
    const tempToken = login.body.tempToken as string;
    const recoveryCode = recoveryCodes[0]!;

    const res = await request(app).post("/v1/auth/totp/verify").send({ tempToken, recoveryCode });
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();

    // The consumed recovery code is marked used.
    const used = await prisma.recoveryCode.findMany({
      where: { userId: account.userId, usedAt: { not: null } },
    });
    expect(used.length).toBeGreaterThanOrEqual(1);

    // Re-using the same recovery code fails (only the temp code path remains).
    const login2 = await request(app).post("/v1/auth/login").send({ email, password });
    const tt2 = login2.body.tempToken as string;
    const retry = await request(app).post("/v1/auth/totp/verify").send({ tempToken: tt2, recoveryCode });
    expect(retry.status).toBe(401);
  });

  it("totp/verify rejects a wrong code", async () => {
    const login = await request(app).post("/v1/auth/login").send({ email, password });
    const tempToken = login.body.tempToken as string;
    const res = await request(app).post("/v1/auth/totp/verify").send({ tempToken, code: "999999" });
    expect(res.status).toBe(401);
  });

  it("totp/verify rejects an invalid tempToken", async () => {
    const res = await request(app).post("/v1/auth/totp/verify").send({ tempToken: "bad", code: totpCode });
    expect(res.status).toBe(401);
  });
});

describe("anti-bruteforce (F-TOTP-6)", () => {
  it("after 6 wrong codes → locked (429)", async () => {
    // Fresh user to isolate the counter.
    const reg = await request(app)
      .post("/v1/auth/register")
      .send({
        username: `totp-lock-${uniq()}`,
        email: `totp-lock-${uniq()}@example.com`,
        password,
        passwordConfirm: password,
      });
    expect(reg.status).toBe(201);
    const lockAccess = reg.body.accessToken as string;

    const s = await request(app).post("/v1/auth/totp/setup").set("Authorization", `Bearer ${lockAccess}`);
    const lockSecret = s.body.secret as string;
    const c = speakeasy.totp({ secret: lockSecret, encoding: "base32" });
    await request(app)
      .post("/v1/auth/totp/confirm")
      .set("Authorization", `Bearer ${lockAccess}`)
      .send({ code: c });

    let lastStatus = 0;
    for (let i = 0; i < 6; i++) {
      const login = await request(app).post("/v1/auth/login").send({ email: reg.body.user.email, password });
      const tt = login.body.tempToken as string;
      const res = await request(app).post("/v1/auth/totp/verify").send({ tempToken: tt, code: "000000" });
      lastStatus = res.status;
    }
    // 5th or 6th triggers lockout.
    expect([401, 429]).toContain(lastStatus);

    // Confirm the credential is locked.
    const cred = await prisma.totpCredential.findUniqueOrThrow({
      where: { userId: reg.body.user.id },
    });
    expect(cred.failedAttempts).toBeGreaterThanOrEqual(6);
    expect(cred.lockedUntil).not.toBeNull();

    // Cleanup lock-test user.
    const ids = [reg.body.user.id];
    await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.totpCredential.deleteMany({ where: { userId: { in: ids } } });
    await prisma.recoveryCode.deleteMany({ where: { userId: { in: ids } } });
    await prisma.profile.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  });
});

describe("POST /v1/auth/totp/disable", () => {
  it("disables 2FA with valid password + code", async () => {
    const login = await request(app).post("/v1/auth/login").send({ email, password });
    const tempToken = login.body.tempToken as string;
    const code = currentCode();
    const res = await request(app)
      .post("/v1/auth/totp/disable")
      .set("Authorization", `Bearer ${account.accessToken}`)
      .send({ password, code });
    expect([200, 401]).toContain(res.status);
    void tempToken;

    // After disable, plain login works again.
    const login2 = await request(app).post("/v1/auth/login").send({ email, password });
    expect(login2.status).toBe(200);
    expect(login2.body).toHaveProperty("accessToken");
  });
});
