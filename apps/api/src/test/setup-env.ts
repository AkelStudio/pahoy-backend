/**
 * Seeds the minimum environment the module-level `config` singleton requires
 * (`@pahoy/config` calls loadConfig() at import time). Individual tests exercise
 * explicit probe injection and are unaffected by these globals.
 */
process.env.NODE_ENV ??= "test";
process.env.DATABASE_URL ??= "postgresql://pahoy:pahoy@localhost:5433/pahoy";
process.env.JWT_SECRET ??= "a".repeat(32);
process.env.TOTP_ENCRYPTION_KEY ??= "b".repeat(32);
// LOG_LEVEL minimal keeps pino quiet-ish during tests.
process.env.LOG_LEVEL ??= "fatal";

// Prove the public/internal endpoint split (ADR 0009): presigned URLs must be
// signed for S3_PUBLIC_ENDPOINT, never this deliberately-unreachable internal one.
process.env.S3_ENDPOINT ??= "http://internal-minio.invalid:9000";
process.env.S3_PUBLIC_ENDPOINT ??= "http://localhost:9000";
