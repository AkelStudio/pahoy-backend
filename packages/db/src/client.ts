import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from "./generated/prisma/client";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required to construct the Prisma client");
}

/**
 * Prisma singleton backed by the pg driver adapter (design §2.1). Local
 * TLS-off Postgres/PostGIS containers use the defaults; prod RDS configures
 * SSL via the adapter's connection-pool options.
 */
const adapter = new PrismaPg({ connectionString });

export const prisma = new PrismaClient({ adapter });

export type { PrismaClient };
export { Prisma };
