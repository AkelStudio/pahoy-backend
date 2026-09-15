import { Router } from "express";
import {
  skillCreateRequestSchema,
  skillUpdateRequestSchema,
  skillSearchQuerySchema,
  skillRetrieveParamsSchema,
} from "@pahoy/shared/schemas";
import { fromZodError, NotFound } from "@pahoy/shared";
import { setETag, parseIfMatch } from "@pahoy/shared/occ";
import {
  createSkill,
  mySkills,
  listSkills,
  getSkill,
  updateSkill,
  deleteSkill,
  searchSkills,
} from "../skills/service.js";
import { requireAuth } from "../middleware/auth.js";

function num(v: string | undefined): number | undefined {
  return v === undefined || v === "" ? undefined : Number(v);
}

export function createSkillsRouter(): Router {
  const router = Router();

  /** GET /v1/skills/search — geospatial search (F-SKILL-1). */
  router.get("/search", requireAuth, async (req, res, next) => {
    try {
      const parsed = skillSearchQuerySchema.safeParse(req.query);
      if (!parsed.success) throw fromZodError(parsed.error);
      const q = parsed.data;
      const result = await searchSkills(req.userId!, {
        latitude: num(q.latitude),
        longitude: num(q.longitude),
        radiusMeters: num(q.radiusMeters),
        text: q.text,
        proficiency: q.proficiency ? Number(q.proficiency) : undefined,
        page: q.page ? Number(q.page) : 1,
        pageSize: q.pageSize ? Number(q.pageSize) : undefined,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /** GET /v1/skills/list?talent=<uuid> — skills for a talent (F-SKILL-2). */
  router.get("/list", requireAuth, async (req, res, next) => {
    try {
      const talent = typeof req.query.talent === "string" ? req.query.talent : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(talent)) {
        throw new NotFound("Talent not found");
      }
      const result = await listSkills(
        talent,
        Number(typeof req.query.page === "string" ? req.query.page : 1),
        typeof req.query.pageSize === "string" ? Number(req.query.pageSize) : undefined,
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /** GET /v1/skills/retrieve/:skillId (F-SKILL-3). */
  router.get("/retrieve/:skillId", requireAuth, async (req, res, next) => {
    try {
      const parsed = skillRetrieveParamsSchema.safeParse(req.params);
      if (!parsed.success) throw fromZodError(parsed.error);
      const skill = await getSkill(parsed.data.skillId);
      res.setHeader("etag", setETag(skill.version));
      res.json(skill);
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/skills/create (F-SKILL-4). */
  router.post("/create", requireAuth, async (req, res, next) => {
    try {
      const parsed = skillCreateRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      const skill = await createSkill(req.userId!, parsed.data);
      res.status(201).json(skill);
    } catch (err) {
      next(err);
    }
  });

  /** PATCH /v1/skills/update/:skillId — owner-only, OCC-guarded (F-SKILL-5). */
  router.patch("/update/:skillId", requireAuth, async (req, res, next) => {
    try {
      const idParsed = skillRetrieveParamsSchema.safeParse(req.params);
      if (!idParsed.success) throw fromZodError(idParsed.error);
      const bodyParsed = skillUpdateRequestSchema.safeParse(req.body);
      if (!bodyParsed.success) throw fromZodError(bodyParsed.error);
      const version = parseIfMatch(req.get("if-match"));
      const skill = await updateSkill(req.userId!, idParsed.data.skillId, version, bodyParsed.data);
      res.setHeader("etag", setETag(skill.version));
      res.json(skill);
    } catch (err) {
      next(err);
    }
  });

  /** DELETE /v1/skills/delete/:skillId — owner-only, OCC-guarded (F-SKILL-6). */
  router.delete("/delete/:skillId", requireAuth, async (req, res, next) => {
    try {
      const idParsed = skillRetrieveParamsSchema.safeParse(req.params);
      if (!idParsed.success) throw fromZodError(idParsed.error);
      const version = parseIfMatch(req.get("if-match"));
      await deleteSkill(req.userId!, idParsed.data.skillId, version);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  /** GET /v1/skills/my-skills (F-SKILL-7). */
  router.get("/my-skills", requireAuth, async (req, res, next) => {
    try {
      const result = await mySkills(
        req.userId!,
        Number(req.query.page ?? 1),
        req.query.pageSize ? Number(req.query.pageSize) : undefined,
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
