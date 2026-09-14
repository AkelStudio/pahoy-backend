import { Router } from "express";
import {
  gigCreateRequestSchema,
  gigUpdateRequestSchema,
  gigSearchQuerySchema,
  gigRetrieveParamsSchema,
} from "@pahoy/shared/schemas";
import { fromZodError, NotFound } from "@pahoy/shared";
import { setETag, parseIfMatch } from "@pahoy/shared/occ";
import {
  createGig,
  myGigs,
  listGigs,
  getGig,
  updateGig,
  deleteGig,
  searchGigs,
} from "../gigs/service.js";
import { requireAuth } from "../middleware/auth.js";

function num(v: unknown): number | undefined {
  return v === undefined || v === "" ? undefined : Number(v);
}
function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

export function createGigsRouter(): Router {
  const router = Router();

  /** GET /v1/gigs/list?talent=<uuid> (F-GIG-1). */
  router.get("/list", requireAuth, async (req, res, next) => {
    try {
      const talent = str(req.query.talent) ?? "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(talent)) {
        throw new NotFound("Talent not found");
      }
      const result = await listGigs(talent, Number(str(req.query.page) ?? 1), num(req.query.pageSize));
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /** GET /v1/gigs/retrieve/:gigId (+ talentInfo) (F-GIG-2). */
  router.get("/retrieve/:gigId", requireAuth, async (req, res, next) => {
    try {
      const parsed = gigRetrieveParamsSchema.safeParse(req.params);
      if (!parsed.success) throw fromZodError(parsed.error);
      const gig = await getGig(parsed.data.gigId);
      res.setHeader("etag", setETag(gig.version));
      res.json(gig);
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/gigs/create (F-GIG-3). */
  router.post("/create", requireAuth, async (req, res, next) => {
    try {
      const parsed = gigCreateRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      const gig = await createGig(req.userId!, parsed.data);
      res.status(201).json(gig);
    } catch (err) {
      next(err);
    }
  });

  /** PATCH /v1/gigs/update/:gigId — owner-only, OCC (F-GIG-4). */
  router.patch("/update/:gigId", requireAuth, async (req, res, next) => {
    try {
      const idParsed = gigRetrieveParamsSchema.safeParse(req.params);
      if (!idParsed.success) throw fromZodError(idParsed.error);
      const bodyParsed = gigUpdateRequestSchema.safeParse(req.body);
      if (!bodyParsed.success) throw fromZodError(bodyParsed.error);
      const version = parseIfMatch(req.get("if-match"));
      const gig = await updateGig(req.userId!, idParsed.data.gigId, version, bodyParsed.data);
      res.setHeader("etag", setETag(gig.version));
      res.json(gig);
    } catch (err) {
      next(err);
    }
  });

  /** DELETE /v1/gigs/delete/:gigId — owner-only, OCC (F-GIG-5). */
  router.delete("/delete/:gigId", requireAuth, async (req, res, next) => {
    try {
      const idParsed = gigRetrieveParamsSchema.safeParse(req.params);
      if (!idParsed.success) throw fromZodError(idParsed.error);
      const version = parseIfMatch(req.get("if-match"));
      await deleteGig(req.userId!, idParsed.data.gigId, version);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  /** GET /v1/gigs/search — active-only geo search (F-GIG-6). */
  router.get("/search", requireAuth, async (req, res, next) => {
    try {
      const parsed = gigSearchQuerySchema.safeParse(req.query);
      if (!parsed.success) throw fromZodError(parsed.error);
      const q = parsed.data;
      const result = await searchGigs(req.userId!, {
        latitude: num(q.latitude),
        longitude: num(q.longitude),
        radiusMeters: num(q.radiusMeters),
        text: str(q.text),
        page: Number(str(q.page) ?? 1),
        pageSize: num(q.pageSize),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /** GET /v1/gigs/my-gigs?isActive= (F-GIG-7). */
  router.get("/my-gigs", requireAuth, async (req, res, next) => {
    try {
      const raw = req.query.isActive;
      const isActive = raw === "true" ? true : raw === "false" ? false : undefined;
      const result = await myGigs(
        req.userId!,
        isActive,
        Number(str(req.query.page) ?? 1),
        num(req.query.pageSize),
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}