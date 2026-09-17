import { Router } from "express";
import { mediaPresignRequestSchema } from "@pahoy/shared/schemas";
import { fromZodError, Unauthorized, NotFound } from "@pahoy/shared";
import { presignUpload, presignDownload, isMediaKey, PUBLIC_READ_SCOPES } from "../media/service.js";
import { requireAuth, optionalAuth } from "../middleware/auth.js";

/** Express 4 params can be `string | string[]`; only accept plain strings. */
const asString = (value: unknown): string => (typeof value === "string" ? value : "");

export function createMediaRouter(): Router {
  const router = Router();

  /** POST /v1/media/presign → { url, key, headers } (design §4.5, F-MEDIA-1). */
  router.post("/presign", requireAuth, async (req, res, next) => {
    try {
      const parsed = mediaPresignRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      const result = await presignUpload(req.userId!, parsed.data);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /**
   * GET /v1/media/:userId/:scope/:filename → 302 to a short-lived presigned GET
   * (ADR 0011). `profile`/`gig` objects are marketplace content and readable
   * without auth; `message` attachments require an authenticated participant —
   * the participant check itself lives with the chat module, so this endpoint
   * only enforces authentication for that scope.
   */
  router.get("/:userId/:scope/:filename", optionalAuth, async (req, res, next) => {
    try {
      const userId = asString(req.params.userId);
      const scope = asString(req.params.scope);
      const filename = asString(req.params.filename);

      // Validate the key shape BEFORE the auth rule so malformed keys are a
      // uniform 404 (no shape oracle, no auth-dependent responses).
      if (!isMediaKey({ userId, scope, filename })) {
        throw new NotFound("Media not found");
      }

      if (!PUBLIC_READ_SCOPES.has(scope) && !req.userId) {
        throw new Unauthorized("Authentication required to read this media");
      }

      const { url } = await presignDownload({ userId, scope, filename });
      if (PUBLIC_READ_SCOPES.has(scope)) {
        // ADR 0011: profile/gig media is public marketplace content embedded
        // from other origins (app.pahoy.online, Capacitor's https://localhost),
        // so it must opt out of helmet's default
        // `Cross-Origin-Resource-Policy: same-origin`. Private `message`
        // attachments keep the strict default.
        res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      }
      res.redirect(302, url);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
