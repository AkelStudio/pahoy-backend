import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import type { HealthProbe } from "./routes/health.js";

function appWithProbes(probes: HealthProbe[]) {
  return createApp({ probes });
}

describe("health endpoints", () => {
  it("GET /v1/health/live returns { status: ok } (200)", async () => {
    const res = await request(appWithProbes([])).get("/v1/health/live");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("GET /v1/health/ready returns 200 ok when all probes up", async () => {
    const probes: HealthProbe[] = [
      { name: "db", check: async () => true },
      { name: "redis", check: async () => true },
    ];
    const res = await request(appWithProbes(probes)).get("/v1/health/ready");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", db: "up", redis: "up" });
  });

  it("GET /v1/health/ready returns 503 degraded when a probe is down", async () => {
    const probes: HealthProbe[] = [
      { name: "db", check: async () => true },
      { name: "redis", check: async () => false },
    ];
    const res = await request(appWithProbes(probes)).get("/v1/health/ready");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "degraded", db: "up", redis: "down" });
  });
});

describe("conventions", () => {
  it("route base is /v1 (no /v1/auth/../ without it)", async () => {
    const res = await request(appWithProbes([])).get("/v1");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("trailing-slash route returns 404 NOT_FOUND envelope", async () => {
    const res = await request(appWithProbes([])).get("/v1/auth/login/");
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: "NOT_FOUND", requestId: expect.any(String) });
  });

  it("unknown /v1 route returns 404 envelope", async () => {
    const res = await request(appWithProbes([])).get("/v1/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("error envelope shape includes requestId", async () => {
    const res = await request(appWithProbes([])).get("/v1/nope");
    expect(res.body).toEqual({
      error: {
        code: "NOT_FOUND",
        message: expect.any(String),
        requestId: expect.any(String),
      },
    });
  });

  it("malformed JSON body returns 400 BAD_REQUEST", async () => {
    const res = await request(appWithProbes([]))
      .post("/v1/auth/login")
      .set("Content-Type", "application/json")
      .send("{ not json");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("BAD_REQUEST");
  });
});
