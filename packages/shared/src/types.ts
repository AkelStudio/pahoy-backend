import type { ValidationError } from "./errors/index.js";
import type { PageResult, CursorResult } from "./pagination/index.js";

/**
 * Shared response envelope types (design §3.1).
 */

/** Standard error envelope body. */
export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    currentVersion?: number;
    requestId?: string;
  };
}

/** A paginated collection envelope. */
export type CollectionEnvelope<T> = PageResult<T> | CursorResult<T>;

export type { ValidationError, PageResult, CursorResult };
