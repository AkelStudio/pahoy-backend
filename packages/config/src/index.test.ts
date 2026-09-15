import { describe, expect, it } from "vitest";
import { loadConfig, validate } from "../src/index.js";
import type { Config } from "../src/schema.js";

/** Minimal env carrying only the required keys + min-length secrets. */
const REQUIRED: Record<string, string> = {
  DATABASE_URL: "postgresql://pahoy:pahoy@localhost:5432/pahoy",
  JWT_SECRET: "a".repeat(32),
  TOTP_ENCRYPTION_KEY: "b".repeat(32),
};

function withDefaults(overrides: Record<string, string> = {}): Record<string, string> {
  return { ...REQUIRED, ...overrides };
}

describe("validate", () => {
  it("succeeds with the required keys present", () => {
    const res = validate(withDefaults());
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.DATABASE_URL).toBe(REQUIRED.DATABASE_URL);
    }
  });

  it("fails when a required key is missing", () => {
    const res = validate({});
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error).toContain("DATABASE_URL");
      expect(res.error).toContain("JWT_SECRET");
      expect(res.error).toContain("TOTP_ENCRYPTION_KEY");
    }
  });

  it("fails when DATABASE_URL is present but empty", () => {
    const res = validate(withDefaults({ DATABASE_URL: "" }));
    expect(res.success).toBe(false);
  });

  it("fails when JWT_SECRET is too short", () => {
    const res = validate(withDefaults({ JWT_SECRET: "short" }));
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toContain("JWT_SECRET");
  });

  it("fails when a numeric env is not a number", () => {
    const res = validate(withDefaults({ PORT: "not-a-number" }));
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toContain("PORT");
  });

  it("fails when PAGE_SIZE is zero or negative", () => {
    const res = validate(withDefaults({ PAGE_SIZE: "0" }));
    expect(res.success).toBe(false);
  });

  it("fails on an unknown NODE_ENV", () => {
    const res = validate(withDefaults({ NODE_ENV: "prod" }));
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toContain("NODE_ENV");
  });

  it("fails when LOG_LEVEL is invalid", () => {
    const res = validate(withDefaults({ LOG_LEVEL: "loud" }));
    expect(res.success).toBe(false);
  });
});

describe("defaults", () => {
  it("applies sensible defaults for optional keys", () => {
    const res = validate(withDefaults());
    expect(res.success).toBe(true);
    const cfg = (res as { success: true; data: Config }).data;

    expect(cfg.NODE_ENV).toBe("development");
    expect(cfg.PORT).toBe(4000);
    expect(cfg.GATEWAY_PORT).toBe(4001);
    expect(cfg.REDIS_URL).toBe("redis://localhost:6379");
    expect(cfg.JWT_ACCESS_TTL).toBe("15m");
    expect(cfg.JWT_REFRESH_TTL).toBe("7d");
    expect(cfg.REFRESH_GRACE_SECONDS).toBe(30);
    expect(cfg.TOTP_ISSUER).toBe("PaHoy");
    expect(cfg.S3_ENDPOINT).toBe("http://localhost:9000");
    expect(cfg.S3_PUBLIC_ENDPOINT).toBeUndefined(); // falls back to S3_ENDPOINT at use sites (ADR 0009)
    expect(cfg.S3_BUCKET).toBe("pahoy");
    expect(cfg.S3_REGION).toBe("us-east-1");
    expect(cfg.S3_PRESIGN_TTL).toBe(900);
    expect(cfg.CORS_ORIGINS).toEqual(["*"]);
    expect(cfg.LOG_LEVEL).toBe("info");
    expect(cfg.RATE_LIMIT_AUTH_MAX).toBe(10);
    expect(cfg.RATE_LIMIT_GENERAL_MAX).toBe(600);
    expect(cfg.IDEMPOTENCY_TTL).toBe(86_400);
    expect(cfg.PAGE_SIZE).toBe(20);
  });

  it("preserves an explicit S3_PUBLIC_ENDPOINT (ADR 0009)", () => {
    const res = validate(withDefaults({ S3_PUBLIC_ENDPOINT: "https://files.example.com" }));
    expect(res.success).toBe(true);
    const cfg = (res as { success: true; data: Config }).data;
    expect(cfg.S3_PUBLIC_ENDPOINT).toBe("https://files.example.com");
    expect(cfg.S3_ENDPOINT).toBe("http://localhost:9000");
  });

  it("parses CORS_ORIGINS as a comma-separated list", () => {
    const res = validate(withDefaults({ CORS_ORIGINS: "https://a.com, https://b.com " }));
    expect(res.success).toBe(true);
    const cfg = (res as { success: true; data: Config }).data;
    expect(cfg.CORS_ORIGINS).toEqual(["https://a.com", "https://b.com"]);
  });

  it("accepts explicit overrides over defaults", () => {
    const res = validate(withDefaults({ PORT: "8080", PAGE_SIZE: "50", NODE_ENV: "production" }));
    expect(res.success).toBe(true);
    const cfg = (res as { success: true; data: Config }).data;
    expect(cfg.PORT).toBe(8080);
    expect(cfg.PAGE_SIZE).toBe(50);
    expect(cfg.NODE_ENV).toBe("production");
  });
});

describe("loadConfig", () => {
  it("throws when a required key is missing", () => {
    expect(() => loadConfig({})).toThrow(/Invalid configuration/);
  });

  it("throws when a value is invalid", () => {
    expect(() => loadConfig(withDefaults({ PAGE_SIZE: "-5" }))).toThrow(/Invalid configuration/);
  });

  it("returns a deeply frozen config object", () => {
    const cfg = loadConfig(withDefaults());
    expect(Object.isFrozen(cfg)).toBe(true);
    expect(Object.isFrozen(cfg.CORS_ORIGINS)).toBe(true);
    // The object is deeply frozen: assignment throws in strict mode.
    expect(() => {
      (cfg as unknown as { PORT: number }).PORT = 9999;
    }).toThrow();
  });

  it("coerces numeric string values", () => {
    const cfg = loadConfig(withDefaults({ PORT: "9000", PAGE_SIZE: "10", IDEMPOTENCY_TTL: "3600" }));
    expect(cfg.PORT).toBe(9000);
    expect(cfg.PAGE_SIZE).toBe(10);
    expect(cfg.IDEMPOTENCY_TTL).toBe(3600);
  });
});
