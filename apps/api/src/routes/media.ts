import { Router } from "express";
import { mediaPresignRequestSchema } from "@pahoy/shared/schemas";
import { fromZodError } from "@pahoy/shared";
import { presignUpload } from "../media/service.js";
import { requireAuth } from "../middleware/auth.js";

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

  return router;
}
