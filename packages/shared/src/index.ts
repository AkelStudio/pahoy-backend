/**
 * @pahoy/shared public surface: errors + mappers, pagination, constants, enums,
 * and shared response types.
 */
export * as errors from "./errors/index.js";
export * as pagination from "./pagination/index.js";
export * from "./constants.js";
export * from "./enums.js";
export * from "./types.js";
export type { AppError, ZodFieldErrors } from "./errors/index.js";