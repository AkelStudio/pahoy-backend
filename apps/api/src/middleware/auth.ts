import type { NextFunction, Request, Response } from "express";
import { Unauthorized } from "@pahoy/shared";
import { verifyAccessToken } from "../auth/jwt.js";

/**
 * Require a valid Bearer access token. On success sets `req.userId` (and
 * `req.username`); otherwise 401. (design §3.1 auth scheme)
 */
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.get("authorization");
  if (!header || !header.startsWith("Bearer ")) {
    next(new Unauthorized("Missing bearer token"));
    return;
  }
  const token = header.slice("Bearer ".length).trim();
  const payload = verifyAccessToken(token);
  if (!payload || payload.typ !== "access") {
    next(new Unauthorized("Invalid or expired token"));
    return;
  }
  req.userId = payload.sub;
  req.username = payload.username;
  next();
}

/**
 * Attach `req.userId` when a valid Bearer access token is present, but never
 * reject the request. Used by endpoints that are public for some inputs and
 * protected for others (media reads, ADR 0011).
 */
export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.get("authorization");
  if (header && header.startsWith("Bearer ")) {
    const payload = verifyAccessToken(header.slice("Bearer ".length).trim());
    if (payload && payload.typ === "access") {
      req.userId = payload.sub;
      req.username = payload.username;
    }
  }
  next();
}
