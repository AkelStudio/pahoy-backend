import type { Request } from "express";

declare global {
  namespace Express {
    interface Request {
      /** Request id assigned by requestIdMiddleware (correlates with pino log). */
      requestId?: string;
      /** Authenticated user id set by auth middleware (T09+). */
      userId?: string;
      /** Authenticated username set by auth middleware (T09+). */
      username?: string;
    }
  }
}

export type PahoyRequest = Request;
