import { Router } from "express";
import {
  contractCreateRequestSchema,
  contractUpdateRequestSchema,
  uuidSchema,
} from "@pahoy/shared/schemas";
import { fromZodError, HEADERS } from "@pahoy/shared";
import { setETag, parseIfMatch } from "@pahoy/shared/occ";
import {
  listContracts,
  getContract,
  createContract,
  updateContract,
  deleteContract,
  acceptContract,
  type ContractListFilters,
} from "../contracts/service.js";
import { requireAuth } from "../middleware/auth.js";

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}
function num(v: unknown): number | undefined {
  return typeof v === "string" && v.length > 0 ? Number(v) : undefined;
}

export function createContractsRouter(): Router {
  const router = Router();

  /** GET /v1/contracts/list — filters + enriched items (F-CTR-1). */
  router.get("/list", requireAuth, async (req, res, next) => {
    try {
      const filters: ContractListFilters = {
        status: str(req.query.status),
        minPrice: str(req.query.minPrice),
        maxPrice: str(req.query.maxPrice),
        minCreatedAt: str(req.query.minCreatedAt),
        maxCreatedAt: str(req.query.maxCreatedAt),
        minUpdatedAt: str(req.query.minUpdatedAt),
        maxUpdatedAt: str(req.query.maxUpdatedAt),
      };
      const result = await listContracts(
        req.userId!,
        filters,
        num(req.query.page) ?? 1,
        num(req.query.pageSize),
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /** GET /v1/contracts/retrieve/:contractId — access-controlled (F-CTR-2). */
  router.get("/retrieve/:contractId", requireAuth, async (req, res, next) => {
    try {
      const parsed = uuidSchema.safeParse(req.params.contractId);
      if (!parsed.success) throw fromZodError(parsed.error);
      const contract = await getContract(req.userId!, parsed.data);
      res.setHeader("etag", setETag(contract.version));
      res.json(contract);
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/contracts/create — Proposal; accepts Idempotency-Key (F-CTR-3). */
  router.post("/create", requireAuth, async (req, res, next) => {
    try {
      const parsed = contractCreateRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      const idempotencyKey = str(req.get(HEADERS.idempotencyKey));
      const result = await createContract(req.userId!, parsed.data, idempotencyKey);
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  /** PATCH /v1/contracts/update/:contractId — status/price, OCC (F-CTR-4). */
  router.patch("/update/:contractId", requireAuth, async (req, res, next) => {
    try {
      const idParsed = uuidSchema.safeParse(req.params.contractId);
      if (!idParsed.success) throw fromZodError(idParsed.error);
      const bodyParsed = contractUpdateRequestSchema.safeParse(req.body);
      if (!bodyParsed.success) throw fromZodError(bodyParsed.error);
      const version = parseIfMatch(req.get("if-match"));
      const contract = await updateContract(req.userId!, idParsed.data, version, bodyParsed.data);
      res.setHeader("etag", setETag(contract.version));
      res.json(contract);
    } catch (err) {
      next(err);
    }
  });

  /** PATCH /v1/contracts/accept/:contractId — atomic claim, OCC + Idempotency-Key (F-CTR-6). */
  router.patch("/accept/:contractId", requireAuth, async (req, res, next) => {
    try {
      const idParsed = uuidSchema.safeParse(req.params.contractId);
      if (!idParsed.success) throw fromZodError(idParsed.error);
      const version = parseIfMatch(req.get("if-match"));
      const idempotencyKey = str(req.get(HEADERS.idempotencyKey));
      const result = await acceptContract(req.userId!, idParsed.data, version, idempotencyKey);
      res.setHeader("etag", setETag(result.body.version));
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  /** DELETE /v1/contracts/delete/:contractId — OCC (F-CTR-5). */
  router.delete("/delete/:contractId", requireAuth, async (req, res, next) => {
    try {
      const idParsed = uuidSchema.safeParse(req.params.contractId);
      if (!idParsed.success) throw fromZodError(idParsed.error);
      const version = parseIfMatch(req.get("if-match"));
      await deleteContract(req.userId!, idParsed.data, version);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  return router;
}