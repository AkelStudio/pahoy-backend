import { Router } from "express";
import { profileUpdateRequestSchema } from "@pahoy/shared/schemas";
import { fromZodError } from "@pahoy/shared";
import { setETag, parseIfMatch } from "@pahoy/shared/occ";
import { retrieveProfile, updateProfile } from "../profile/service.js";
import { requireAuth } from "../middleware/auth.js";

export function createProfileRouter(): Router {
  const router = Router();

  /** GET /v1/profile/retrieve → Profile + gigCount + version + ETag (F-PROF-1). */
  router.get("/retrieve", requireAuth, async (req, res, next) => {
    try {
      const profile = await retrieveProfile(req.userId!);
      res.setHeader("etag", setETag(profile.version));
      res.json(profile);
    } catch (err) {
      next(err);
    }
  });

  /** PATCH /v1/profile/update → guarded partial update (If-Match), onboarding rules. */
  router.patch("/update", requireAuth, async (req, res, next) => {
    try {
      const parsed = profileUpdateRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      const version = parseIfMatch(req.get("if-match"));
      const profile = await updateProfile(req.userId!, version, parsed.data);
      res.setHeader("etag", setETag(profile.version));
      res.json(profile);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
