import { prisma } from "@pahoy/db";
import type { HealthProbe } from "./health.js";

/**
 * DB probe: `SELECT 1` via the pg-adapter-backed Prisma client.
 */
export const dbProbe: HealthProbe = {
  name: "db",
  async check() {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  },
};

/**
 * Build a Redis probe once the shared ioredis abstraction exists (deferred to
 * the Redis task). Until then, callers may inject any check; the default app
 * factory only checks DB, so readiness doesn't report a false Redis "down".
 */
export function makeRedisProbe(ping: () => Promise<unknown>): HealthProbe {
  return {
    name: "redis",
    async check() {
      await ping();
      return true;
    },
  };
}

/** Default probes used when none are injected. */
export function defaultProbes(): HealthProbe[] {
  return [dbProbe];
}