import { Router } from "express";
import {
  registerRequestSchema,
  loginRequestSchema,
  refreshRequestSchema,
  logoutRequestSchema,
  changeEmailRequestSchema,
  changePasswordRequestSchema,
  deleteAccountRequestSchema,
  updateLocationRequestSchema,
  totpConfirmRequestSchema,
  totpVerifyRequestSchema,
  totpDisableRequestSchema,
  totpRecoveryRequestSchema,
} from "@pahoy/shared/schemas";
import { fromZodError } from "@pahoy/shared";
import { setETag, parseIfMatch } from "@pahoy/shared/occ";
import { register, login, getUser } from "../auth/service.js";
import { rotateRefreshToken, revokeRefreshToken } from "../auth/session.js";
import {
  changeEmail,
  changePassword,
  deleteAccount,
  updateLocation,
} from "../auth/account.js";
import {
  totpSetup,
  totpConfirm,
  totpVerify,
  totpDisable,
  totpRecovery,
} from "../auth/totp.js";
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

  /** POST /v1/auth/change-email → update the email (OQ-3: no verification email sent). */
  router.post("/change-email", requireAuth, async (req, res, next) => {
    try {
      const parsed = changeEmailRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      const user = await changeEmail(req.userId!, parsed.data);
      res.json(user);
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/auth/change-password → update hash + revoke all refresh tokens. */
  router.post("/change-password", requireAuth, async (req, res, next) => {
    try {
      const parsed = changePasswordRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      await changePassword(req.userId!, parsed.data);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/auth/delete-account → anonymize (soft-delete), 204. */
  router.post("/delete-account", requireAuth, async (req, res, next) => {
    try {
      const parsed = deleteAccountRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      await deleteAccount(req.userId!, parsed.data);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  /** PATCH /v1/auth/update-location → OCC-guarded location update (If-Match → ETag). */
  router.patch("/update-location", requireAuth, async (req, res, next) => {
    try {
      const parsed = updateLocationRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      const version = parseIfMatch(req.get("if-match"));
      const user = await updateLocation(req.userId!, version, parsed.data);
      res.setHeader("etag", setETag(user.version));
      res.json(user);
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/auth/totp/setup → { secret, otpauthUrl } (no partial state). */
  router.post("/totp/setup", requireAuth, async (req, res, next) => {
    try {
      res.json(await totpSetup(req.userId!));
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/auth/totp/confirm { code } → { recoveryCodes } (once). */
  router.post("/totp/confirm", requireAuth, async (req, res, next) => {
    try {
      const parsed = totpConfirmRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      res.json(await totpConfirm(req.userId!, parsed.data.code));
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/auth/totp/verify { tempToken, code? | recoveryCode? } → tokens. */
  router.post("/totp/verify", async (req, res, next) => {
    try {
      const parsed = totpVerifyRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      const result = await totpVerify(parsed.data.tempToken, parsed.data.code, parsed.data.recoveryCode);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/auth/totp/disable { password, code } → 200. */
  router.post("/totp/disable", requireAuth, async (req, res, next) => {
    try {
      const parsed = totpDisableRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      await totpDisable(req.userId!, parsed.data.password, parsed.data.code);
      res.status(200).json({ detail: "2FA disabled" });
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/auth/totp/recovery { password } → new recovery codes. */
  router.post("/totp/recovery", requireAuth, async (req, res, next) => {
    try {
      const parsed = totpRecoveryRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      res.json(await totpRecovery(req.userId!, parsed.data.password));
    } catch (err) {
      next(err);
    }
  });

  return router;
}