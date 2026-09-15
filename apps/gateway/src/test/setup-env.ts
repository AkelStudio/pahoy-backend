/**
 * Seeds the minimum environment the module-level `config` singleton requires.
 */
process.env.NODE_ENV ??= "test";
process.env.DATABASE_URL ??= "postgresql://pahoy:pahoy@localhost:5433/pahoy";
process.env.JWT_SECRET ??= "a".repeat(32);
process.env.TOTP_ENCRYPTION_KEY ??= "b".repeat(32);
process.env.LOG_LEVEL ??= "fatal";
process.env.REDIS_URL ??= "redis://localhost:6379";
