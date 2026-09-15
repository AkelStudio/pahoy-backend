import { z } from "zod";

/**
 * Defines the environment variable schema validated on boot.
 *
 * Required keys fail fast when missing; optional keys carry development-safe
 * defaults. See design §4.1. OQ-1 (JWT lifetimes + rate-limit thresholds) is
 * resolved here with the defaults documented in requirements.md.
 */

const coerceInt = (name: string) =>
  z.preprocess((v) => (v === undefined || v === "" ? undefined : Number(v)), z.number().int().positive(), {
    errorMap: () => ({ message: `${name} must be a positive integer` }),
  });

const coerceIntNonNegative = (name: string) =>
  z.preprocess((v) => (v === undefined || v === "" ? undefined : Number(v)), z.number().int().nonnegative(), {
    errorMap: () => ({ message: `${name} must be a non-negative integer` }),
  });

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

  // HTTP
  PORT: coerceInt("PORT").default(4000),
  // Gateway binds its own port (separate process). Not in design §4.1 which
  // lists only `PORT`; added for the separate Socket.IO process (T22).
  GATEWAY_PORT: coerceInt("GATEWAY_PORT").default(4001),

  // Infrastructure
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  REDIS_URL: z.string().min(1, "REDIS_URL is required").default("redis://localhost:6379"),

  // JWT / refresh rotation
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  // Access token lifetime (~15m). Kept as a duration string parsed at issuance.
  JWT_ACCESS_TTL: z.string().min(1).default("15m"),
  // Refresh token lifetime (~7d).
  JWT_REFRESH_TTL: z.string().min(1).default("7d"),
  // Reuse-grace window (~30s) tolerating concurrent refresh rotation (§5.3).
  REFRESH_GRACE_SECONDS: coerceIntNonNegative("REFRESH_GRACE_SECONDS").default(30),

  // TOTP 2FA
  TOTP_ISSUER: z.string().min(1).default("PaHoy"),
  // AES-256 key used to encrypt TOTP secrets at rest.
  TOTP_ENCRYPTION_KEY: z.string().min(32, "TOTP_ENCRYPTION_KEY must be at least 32 characters"),

  // S3 / MinIO
  S3_ENDPOINT: z.string().min(1).default("http://localhost:9000"),
  // Address clients use to reach S3/MinIO. Presigned URLs are signed for this
  // host, which may differ from the internal `S3_ENDPOINT` (e.g. in compose the
  // server uses `http://minio:9000` while browsers need `http://localhost:9000`).
  // Falls back to `S3_ENDPOINT` when unset.
  S3_PUBLIC_ENDPOINT: z.string().min(1).optional(),
  S3_BUCKET: z.string().min(1).default("pahoy"),
  S3_REGION: z.string().min(1).default("us-east-1"),
  S3_ACCESS_KEY_ID: z.string().min(1).default("minioadmin"),
  S3_SECRET_ACCESS_KEY: z.string().min(1).default("minioadmin"),
  // Presigned URL TTL in seconds (short, §4.5).
  S3_PRESIGN_TTL: coerceInt("S3_PRESIGN_TTL").default(900),

  // CORS: comma-separated allow-list.
  CORS_ORIGINS: z
    .string()
    .default("*")
    .transform((value) =>
      value
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    ),

  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),

  // Rate limiting (OQ-1 thresholds). Aggressive on auth endpoints.
  RATE_LIMIT_AUTH_WINDOW_MS: coerceInt("RATE_LIMIT_AUTH_WINDOW_MS").default(60_000),
  RATE_LIMIT_AUTH_MAX: coerceInt("RATE_LIMIT_AUTH_MAX").default(10),
  RATE_LIMIT_GENERAL_WINDOW_MS: coerceInt("RATE_LIMIT_GENERAL_WINDOW_MS").default(60_000),
  RATE_LIMIT_GENERAL_MAX: coerceInt("RATE_LIMIT_GENERAL_MAX").default(600),

  // Idempotency key TTL in seconds (~24h, §4.4).
  IDEMPOTENCY_TTL: coerceInt("IDEMPOTENCY_TTL").default(86_400),

  // Default page size for paginated collections.
  PAGE_SIZE: coerceInt("PAGE_SIZE").default(20),
});

export type Config = z.infer<typeof envSchema>;
