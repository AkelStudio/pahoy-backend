import { Router } from "express";

export interface HealthProbe {
  name: "db" | "redis";
  /** Returns true when the dependency is reachable. */
  check: () => Promise<boolean>;
}

export interface HealthState {
  status: "ok" | "degraded";
  db: "up" | "down";
  redis: "up" | "down";
}

/**
 * Build the health router. Probes are injected so tests can simulate
 * dependency up/down without real DB/Redis (design §5.1, F-HLTH-1/2).
 */
export function createHealthRouter(probes: HealthProbe[]): Router {
  const router = Router();

  router.get("/live", (_req, res) => {
    res.json({ status: "ok" });
  });

  router.get("/ready", async (_req, res) => {
    const states = await Promise.all(
      probes.map(async (p) => {
        let up = false;
        try {
          up = await p.check();
        } catch {
          up = false;
        }
        return { name: p.name, up };
      }),
    );

    const byName: Partial<Record<"db" | "redis", "up" | "down">> = {};
    for (const { name, up } of states) {
      byName[name] = up ? "up" : "down";
    }

    const healthy = states.every((s) => s.up);
    const body: HealthState = {
      status: healthy ? "ok" : "degraded",
      db: byName.db ?? "down",
      redis: byName.redis ?? "down",
    };

    res.status(healthy ? 200 : 503).json(body);
  });

  return router;
}
