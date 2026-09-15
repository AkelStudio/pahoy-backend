import { Redis } from "ioredis";
import { prisma } from "@pahoy/db";
import { config } from "@pahoy/config";
import type { HealthProbe } from "./health.js";

/** DB probe: `SELECT 1` via the pg-adapter-backed Prisma client. */
export const dbProbe: HealthProbe = {
  name: "db",
  async check() {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  },
};

// Lazily created so importing/using `defaultProbes()` never opens a connection
// unless readiness is actually probed.
let redisClient: Redis | undefined;

function getRedis(): Redis {
  redisClient ??= new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
  return redisClient;
}

/** Redis probe: `PING`. */
export const redisProbe: HealthProbe = {
  name: "redis",
  async check() {
    const pong = await getRedis().ping();
    return pong === "PONG";
  },
};

/** Build a Redis probe around an arbitrary ping (useful for tests/DI). */
export function makeRedisProbe(ping: () => Promise<unknown>): HealthProbe {
  return {
    name: "redis",
    async check() {
      await ping();
      return true;
    },
  };
}

/** Default probes: DB + Redis (design §5.1 / F-HLTH-2). */
export function defaultProbes(): HealthProbe[] {
  return [dbProbe, redisProbe];
}

/** Close the lazily-created Redis client (graceful shutdown). */
export async function closeProbes(): Promise<void> {
  if (redisClient) {
    const client = redisClient;
    redisClient = undefined;
    await client.quit();
  }
}
