import { Router } from "express";
import { talentSearchQuerySchema } from "@pahoy/shared/schemas";
import { fromZodError } from "@pahoy/shared";
import { searchTalents } from "../talents/service.js";
import { requireAuth } from "../middleware/auth.js";

function num(v: unknown): number | undefined {
  return typeof v === "string" && v.length > 0 ? Number(v) : undefined;
}

export function createTalentsRouter(): Router {
  const router = Router();

  /** GET /v1/talents/search — non-anonymous, distance-ordered (F-TAL-1). */
  router.get("/search", requireAuth, async (req, res, next) => {
    try {
      const parsed = talentSearchQuerySchema.safeParse(req.query);
      if (!parsed.success) throw fromZodError(parsed.error);
      const q = parsed.data;
      const result = await searchTalents(req.userId!, {
        latitude: num(q.latitude),
        longitude: num(q.longitude),
        radiusMeters: num(q.radiusMeters),
        page: num(q.page) ?? 1,
        pageSize: num(q.pageSize),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
