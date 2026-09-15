/**
 * @pahoy/db public surface: the Prisma singleton with the pg driver adapter +
 * re-exported Prisma types/namespace (for where-clause typing in services).
 */
export { prisma, type PrismaClient, Prisma } from "./client.js";
export { prismaChatStore } from "./chat-store.js";
export {
  buildDistanceQuery,
  DEFAULT_RADIUS_METERS,
  type DistanceSearchSpec,
  type BuiltDistanceQuery,
  type GeoPoint,
} from "./geo.js";
