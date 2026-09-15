import type { NextFunction, Request, Response } from "express";
import { randomUUID } from "node:crypto";

/** Generate a request id per request (correlates with the pino log). */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.get("x-request-id");
  req.requestId = incoming && incoming.trim().length > 0 ? incoming.trim() : randomUUID();
  res.setHeader("x-request-id", req.requestId);
  next();
}
