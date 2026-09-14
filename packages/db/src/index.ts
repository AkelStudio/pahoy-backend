/**
 * @pahoy/db public surface: the Prisma singleton with the pg driver adapter +
 * re-exported Prisma types/namespace (for where-clause typing in services).
 */
export { prisma, type PrismaClient, Prisma } from "./client.js";