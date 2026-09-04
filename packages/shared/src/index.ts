/**
 * @pahoy/shared public surface: errors + mappers, pagination, constants, enums,
 * shared response types, and OCC helpers.
 */
export * as errors from "./errors/index.js";
export * as pagination from "./pagination/index.js";
export * as occ from "./occ/index.js";
export * as idempotency from "./idempotency/index.js";
export * from "./constants.js";
export * from "./enums.js";
export * from "./types.js";
export type { AppError, ZodFieldErrors } from "./errors/index.js";