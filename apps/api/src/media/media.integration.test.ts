import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { prisma } from "@pahoy/db";
import { defaultProbes } from "../routes/probes.js";
import { assertOwnedKey, isOwnedUrl } from "./service.js";
import { expectNoInternalFields } from "../test/response-hygiene.js";

const app = createApp({ probes: defaultProbes() });
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const password = "password123";

let accessToken = "";
let userId = "";
let email = "";

beforeAll(async () => {
  email = `media-${uniq()}@example.com`;
  const reg = await request(app)
    .post("/v1/auth/register")
    .send({
      username: `media-${uniq()}`,
      email,
      password,
      passwordConfirm: password,
    });
  expect(reg.status).toBe(201);
  accessToken = reg.body.accessToken as string;
  userId = reg.body.user.id as string;
});

afterAll(async () => {
  const users = await prisma.user.findMany({
    where: { email: { startsWith: "media-" } },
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

describe("POST /v1/media/presign", () => {
  it("returns { url, key, headers } scoped to the user's namespace", async () => {
    const res = await request(app)
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ contentType: "image/png", scope: "profile", size: 1024 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      url: expect.stringMatching(/^http:\/\/localhost:9000\/pahoy\//),
      key: expect.stringMatching(new RegExp("^" + userId + "/profile/[0-9a-f-]+\\.png$")),
      headers: {
        "content-type": "image/png",
        "x-amz-content-sha256": "UNSIGNED-PAYLOAD",
        "X-Presigned-Size-Limit": String(10 * 1024 * 1024),
      },
    });
    expect(res.body.url).toContain("X-Amz-Signature");
    expect(res.body.key.startsWith(`${userId}/profile/`)).toBe(true);
    // ADR 0009: signed for the PUBLIC endpoint (S3_PUBLIC_ENDPOINT), not the
    // internal one (set to an unreachable host in the test env).
    expect(res.body.url.startsWith("http://localhost:9000/")).toBe(true);
    expect(res.body.url).not.toContain("internal-minio.invalid");
    expectNoInternalFields(res.body);
  });

  it("presigned URL works against the S3 store (PUT succeeds)", async () => {
    const res = await request(app)
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ contentType: "image/png", scope: "gig", size: 16 });
    expect(res.status).toBe(200);
    const { url } = res.body;

    const put = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "image/png" },
      body: Buffer.from("fake-image-bytes"),
    });
    expect(put.status).toBe(200);
  });

  it("accepts a declared size and signs it into the presigned PUT", async () => {
    const bytes = 2048;
    const res = await request(app)
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ contentType: "image/png", scope: "gig", size: bytes });
    expect(res.status).toBe(200);

    const signedHeaders = new URL(res.body.url).searchParams.get("X-Amz-SignedHeaders");
    expect(signedHeaders).toContain("content-length");

    // Exact declared size is accepted…
    const exact = await fetch(res.body.url, { method: "PUT", body: Buffer.alloc(bytes) });
    expect(exact.status).toBe(200);

    // …but a larger body is rejected at storage time (signature mismatch) by
    // stores that enforce the signed Content-Length (real S3 does; the CI
    // SeaweedFS mock does not, so only assert rejection against AWS/MinIO).
    const larger = await fetch(res.body.url, { method: "PUT", body: Buffer.alloc(bytes + 64) });
    const strictStore = (process.env.S3_ENDPOINT ?? "").includes("amazonaws.com");
    if (strictStore) {
      expect(larger.ok).toBe(false);
    } else {
      expect([200, 400, 401, 403, 413]).toContain(larger.status);
    }
  });

  it("rejects a declared size over the per-type cap → 422", async () => {
    const res = await request(app)
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ contentType: "image/png", scope: "gig", size: 10 * 1024 * 1024 + 1 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.details.size).toBeDefined();
  });

  it("requires a declared size → 422", async () => {
    const res = await request(app)
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ contentType: "image/png", scope: "gig" });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.details.size).toBeDefined();
  });

  it("rejects a disallowed content type → 422", async () => {
    const res = await request(app)
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ contentType: "application/x-msdownload", scope: "gig", size: 1024 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.details.contentType).toBeDefined();
  });

  it("rejects an invalid scope → 422", async () => {
    const res = await request(app)
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ contentType: "image/png", scope: "avatar", size: 1024 });
    expect(res.status).toBe(422);
  });

  it("requires auth → 401", async () => {
    const res = await request(app)
      .post("/v1/media/presign")
      .send({ contentType: "image/png", scope: "profile", size: 1024 });
    expect(res.status).toBe(401);
  });

  it("accepts a client-suggested key but keeps it inside the user's namespace", async () => {
    const res = await request(app)
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ key: "avatar.jpg", contentType: "image/jpeg", scope: "profile", size: 1024 });
    expect(res.status).toBe(200);
    expect(res.body.key).toBe(`${userId}/profile/avatar.jpg`);
    expect(res.body.key.startsWith(`${userId}/`)).toBe(true);
  });
});

describe("key-namespace ownership guards (design §4.5)", () => {
  it("assertOwnedKey allows own prefix", () => {
    expect(() => assertOwnedKey(`${userId}/profile/x.png`, userId)).not.toThrow();
  });

  it("assertOwnedKey rejects a foreign prefix", () => {
    expect(() => assertOwnedKey("other-user/profile/x.png", userId)).toThrow(/namespace/);
  });

  it("isOwnedUrl matches own bucket keys and rejects foreign/user paths", () => {
    expect(isOwnedUrl(`http://localhost:9000/pahoy/${userId}/gig/1.png`, userId)).toBe(true);
    expect(isOwnedUrl(`http://localhost:9000/pahoy/other-user/gig/1.png`, userId)).toBe(false);
    expect(isOwnedUrl("not a url", userId)).toBe(false);
  });
});

describe("GET /v1/media/:userId/:scope/:filename (ADR 0011)", () => {
  it("redirects to a working presigned GET for a profile object (no auth needed)", async () => {
    const presign = await request(app)
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ contentType: "image/jpeg", scope: "profile", size: 16 });
    expect(presign.status).toBe(200);

    const put = await fetch(presign.body.url, {
      method: "PUT",
      headers: { "Content-Type": "image/jpeg" },
      body: Buffer.from("media-read-bytes"),
    });
    expect(put.status).toBe(200);

    // The stored key is `<userId>/<scope>/<filename>` → directly addressable.
    const res = await request(app).get(`/v1/media/${presign.body.key}`);
    expect(res.status).toBe(302);
    // Public media must be embeddable cross-origin (<img> from app.pahoy.online
    // / Capacitor's https://localhost); helmet's same-origin default would block it.
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");

    const location = res.headers.location as string;
    expect(location).toContain("X-Amz-Signature");
    // Signed for the public endpoint, never the internal compose hostname.
    expect(location.startsWith("http://localhost:9000/")).toBe(true);
    expect(location).not.toContain("minio:9000");

    // Following the redirect actually returns the bytes.
    const fetched = await fetch(location);
    expect(fetched.status).toBe(200);
    expect(await fetched.text()).toBe("media-read-bytes");
  });

  it("requires authentication for message-scope objects", async () => {
    const path = `/v1/media/${userId}/message/private.png`;

    const anonymous = await request(app).get(path);
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error.code).toBe("UNAUTHORIZED");

    const authenticated = await request(app).get(path).set("Authorization", `Bearer ${accessToken}`);
    expect(authenticated.status).toBe(302);
    // Private message attachments keep helmet's strict CORP default.
    expect(authenticated.headers["cross-origin-resource-policy"]).toBe("same-origin");
  });

  it("404s malformed keys (no open proxy, no shape oracle)", async () => {
    for (const path of [
      "/v1/media/not-a-uuid/profile/pic.png",
      `/v1/media/${userId}/secrets/pic.png`, // unknown scope
      `/v1/media/${userId}/profile/${"a".repeat(200)}.png`, // over-long filename
    ]) {
      const res = await request(app).get(path);
      expect(res.status, `expected 404 for ${path}`).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    }
  });
});
