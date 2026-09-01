/**
 * Seeds the minimum environment needed by the module-level `config` singleton
 * (packages/config/src/index.ts calls loadConfig() at import time). Individual
 * tests exercise validate()/loadConfig() with explicit, controlled env objects
 * and are not affected by these globals.
 */
process.env.DATABASE_URL ??= "postgresql://pahoy:pahoy@localhost:5432/pahoy";
process.env.JWT_SECRET ??= "a".repeat(32);
process.env.TOTP_ENCRYPTION_KEY ??= "b".repeat(32);
