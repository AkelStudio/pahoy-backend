/**
 * Domain-level error HEADING_MAP / codes, plus the reserved anonymous user.
 */

/** Fixed UUID for the reserved anonymous replacement `User` (see packages/db seed). */
export const ANONYMOUS_USER_ID = "00000000-0000-4000-8000-000000000001";

/** Default page size (matches `PAGE_SIZE` in packages/config). */
export const DEFAULT_PAGE_SIZE = 20;

/** Cap on page size to prevent pathological range requests. */
export const MAX_PAGE_SIZE = 100;

/** Header names used across the API. */
export const HEADERS = {
  etag: "ETag",
  ifMatch: "If-Match",
  idempotencyKey: "Idempotency-Key",
  requestId: "X-Request-Id",
} as const;

export type HeaderName = (typeof HEADERS)[keyof typeof HEADERS];

export const ERROR_CODES = {
  badRequest: "BAD_REQUEST",
  unauthorized: "UNAUTHORIZED",
  forbidden: "FORBIDDEN",
  notFound: "NOT_FOUND",
  conflict: "CONFLICT",
  preconditionFailed: "PRECONDITION_FAILED",
  validationError: "VALIDATION_ERROR",
  preconditionRequired: "PRECONDITION_REQUIRED",
  rateLimited: "RATE_LIMITED",
  internalError: "INTERNAL_ERROR",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];
