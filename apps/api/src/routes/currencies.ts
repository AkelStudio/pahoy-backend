import { Router } from "express";
import { CURRENCY_CATALOG } from "@pahoy/shared";

/** GET /v1/currencies — the available pricing currencies (public, ADR 0007 v3). */
export function createCurrenciesRouter(): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json({ data: CURRENCY_CATALOG });
  });

  return router;
}
