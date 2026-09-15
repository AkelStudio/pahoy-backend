import type { ZodError } from "zod";
import { ERROR_CODES, type ErrorCode } from "../constants.js";

/** Optional detail payload carried by some errors (validation map, version). */
export interface AppErrorDetails {
  [field: string]: unknown;
}

/**
 * Base application error (design §4.2). `status` + `code` drive the standard
 * error envelope; `details`/`currentVersion` populate their optional slots.
 */
export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: AppErrorDetails;
  readonly currentVersion?: number;
  /** Correlated request id (assigned by the request pipeline). */
  requestId?: string;

  constructor(options: {
    status: number;
    code: ErrorCode;
    message: string;
    details?: AppErrorDetails;
    currentVersion?: number;
  }) {
    super(options.message);
    this.name = new.target.name;
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.currentVersion = options.currentVersion;
  }
}

export class BadRequest extends AppError {
  constructor(message = "Bad request") {
    super({ status: 400, code: ERROR_CODES.badRequest, message });
  }
}

export class Unauthorized extends AppError {
  constructor(message = "Authentication required") {
    super({ status: 401, code: ERROR_CODES.unauthorized, message });
  }
}

export class Forbidden extends AppError {
  constructor(message = "You are not allowed to perform this action") {
    super({ status: 403, code: ERROR_CODES.forbidden, message });
  }
}

export class NotFound extends AppError {
  constructor(message = "Resource not found") {
    super({ status: 404, code: ERROR_CODES.notFound, message });
  }
}

export class Conflict extends AppError {
  constructor(message = "Conflict with the current state of the resource") {
    super({ status: 409, code: ERROR_CODES.conflict, message });
  }
}

export class PreconditionFailed extends AppError {
  constructor(currentVersion: number, message = "Version mismatch") {
    super({ status: 412, code: ERROR_CODES.preconditionFailed, message, currentVersion });
  }
}

export class PreconditionRequired extends AppError {
  constructor(message = "If-Match header is required") {
    super({ status: 428, code: ERROR_CODES.preconditionRequired, message });
  }
}

/** Validation failure carrying a flattened per-field message map. */
export class ValidationError extends AppError {
  constructor(details: AppErrorDetails, message = "Validation failed") {
    super({ status: 422, code: ERROR_CODES.validationError, message, details });
  }
}

export class RateLimited extends AppError {
  constructor(message = "Too many requests") {
    super({ status: 429, code: ERROR_CODES.rateLimited, message });
  }
}

export class InternalError extends AppError {
  constructor(message = "Internal server error") {
    super({ status: 500, code: ERROR_CODES.internalError, message });
  }
}

/** Field-name → message[] map for Zod validation errors. */
export type ZodFieldErrors = Record<string, string[]>;

/**
 * Convert a ZodError into a flattened field map, e.g.
 * `{ email: ["must be a valid email"], "profile.bio": ["too long"] }`.
 */
export function zodFieldErrors(error: ZodError): ZodFieldErrors {
  const out: ZodFieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "(root)";
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

/** Map a ZodError to a `ValidationError` with the flattened field map. */
export function fromZodError(error: ZodError): ValidationError {
  return new ValidationError(zodFieldErrors(error));
}

export type { ErrorCode };
export { ERROR_CODES };

export const errorFactories = {
  badRequest: (m?: string) => new BadRequest(m),
  unauthorized: (m?: string) => new Unauthorized(m),
  forbidden: (m?: string) => new Forbidden(m),
  notFound: (m?: string) => new NotFound(m),
  conflict: (m?: string) => new Conflict(m),
  preconditionFailed: (v: number, m?: string) => new PreconditionFailed(v, m),
  preconditionRequired: (m?: string) => new PreconditionRequired(m),
  validationError: (d: AppErrorDetails, m?: string) => new ValidationError(d, m),
  rateLimited: (m?: string) => new RateLimited(m),
};
