import { Router } from "express";
import {
  registerRequestSchema,
  loginRequestSchema,
  refreshRequestSchema,
  logoutRequestSchema,
} from "@pahoy/shared/schemas";
import { fromZodError } from "@pahoy/shared";
import { register, login, getUser } from "../auth/service.js";
import { rotateRefreshToken, revokeRefreshToken } from "../auth/session.js";
import { requireAuth } from "../middleware/auth.js";

export function createAuthRouter(): Router {
  const router = Router();

  /** POST /v1/auth/register → 201 { accessToken, refreshToken, user } (design §5.1). */
  router.post("/register", async (req, res, next) => {
    try {
      const parsed = registerRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      const result = await register(parsed.data);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/auth/login → { accessToken, refreshToken, user } | { requires2fa, tempToken } (§5.2). */
  router.post("/login", async (req, res, next) => {
    try {
      const parsed = loginRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      const result = await login(parsed.data);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /** GET /v1/auth/user → the authenticated User. */
  router.get("/user", requireAuth, async (req, res, next) => {
    try {
      const user = await getUser(req.userId!);
      res.json(user);
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/auth/refresh → rotated { accessToken, refreshToken, user } (design §5.3). */
  router.post("/refresh", async (req, res, next) => {
    try {
      const parsed = refreshRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      const result = await rotateRefreshToken(parsed.data.refreshToken);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/auth/logout → revoke the refresh token, 204. */
  router.post("/logout", async (req, res, next) => {
    try {
      const parsed = logoutRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      await revokeRefreshToken(parsed.data.refreshToken);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  return router;
}