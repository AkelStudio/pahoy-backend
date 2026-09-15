import { Router } from "express";
import { reviewUpdateRequestSchema, uuidSchema } from "@pahoy/shared/schemas";
import { fromZodError, NotFound } from "@pahoy/shared";
import { setETag, parseIfMatch } from "@pahoy/shared/occ";
import { listReviews, getReview, updateReview, myReviews } from "../reviews/service.js";
import { requireAuth } from "../middleware/auth.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}
function num(v: unknown): number | undefined {
  return typeof v === "string" && v.length > 0 ? Number(v) : undefined;
}

export function createReviewsRouter(): Router {
  const router = Router();

  /** GET /v1/reviews/list?gig=<uuid> (F-REV-1). */
  router.get("/list", requireAuth, async (req, res, next) => {
    try {
      const gig = str(req.query.gig) ?? "";
      if (!UUID_RE.test(gig)) throw new NotFound("Gig not found");
      const result = await listReviews(gig, num(req.query.page) ?? 1, num(req.query.pageSize));
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /** GET /v1/reviews/retrieve/:reviewId (F-REV-2). */
  router.get("/retrieve/:reviewId", requireAuth, async (req, res, next) => {
    try {
      const parsed = uuidSchema.safeParse(req.params.reviewId);
      if (!parsed.success) throw fromZodError(parsed.error);
      const review = await getReview(parsed.data);
      res.setHeader("etag", setETag(review.version));
      res.json(review);
    } catch (err) {
      next(err);
    }
  });

  /** PATCH /v1/reviews/update/:reviewId — caller's side only, OCC (F-REV-3). */
  router.patch("/update/:reviewId", requireAuth, async (req, res, next) => {
    try {
      const idParsed = uuidSchema.safeParse(req.params.reviewId);
      if (!idParsed.success) throw fromZodError(idParsed.error);
      const bodyParsed = reviewUpdateRequestSchema.safeParse(req.body);
      if (!bodyParsed.success) throw fromZodError(bodyParsed.error);
      const version = parseIfMatch(req.get("if-match"));
      const review = await updateReview(req.userId!, idParsed.data, version, bodyParsed.data);
      res.setHeader("etag", setETag(review.version));
      res.json(review);
    } catch (err) {
      next(err);
    }
  });

  /** GET /v1/reviews/my-reviews — filters (F-REV-4). */
  router.get("/my-reviews", requireAuth, async (req, res, next) => {
    try {
      const contractId = str(req.query.contractId);
      if (contractId !== undefined && !UUID_RE.test(contractId)) {
        throw new NotFound("Contract not found");
      }
      const result = await myReviews(
        req.userId!,
        {
          contractId,
          minClientSatisfaction: num(req.query.minClientSatisfaction),
          minTalentSatisfaction: num(req.query.minTalentSatisfaction),
        },
        num(req.query.page) ?? 1,
        num(req.query.pageSize),
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
