import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import pinoHttp from "pino-http";
import { config } from "@pahoy/config";
import { logger } from "./logger.js";
import { requestIdMiddleware } from "./middleware/request-id.js";
import { errorMiddleware } from "./middleware/error.js";
import { createHealthRouter, type HealthProbe } from "./routes/health.js";
import { createAuthRouter } from "./routes/auth.js";
import { createMediaRouter } from "./routes/media.js";
import { createProfileRouter } from "./routes/profile.js";
import { createSkillsRouter } from "./routes/skills.js";
import { createGigsRouter } from "./routes/gigs.js";
import { createContractsRouter } from "./routes/contracts.js";
import { createReviewsRouter } from "./routes/reviews.js";
import { createTalentsRouter } from "./routes/talents.js";
import { createChatRouter } from "./routes/chat.js";
import { createCurrenciesRouter } from "./routes/currencies.js";
import { NotFound } from "@pahoy/shared";

export interface CreateAppOptions {
  probes?: HealthProbe[];
}

/**
 * Build the Express application (design §3.1, §7; T08).
 * - helmet, allow-listed CORS, requestId (pino-http), JSON body parser
 *   (400 on malformed), strict routing (404 on trailing slash).
 * - Routes mounted at `/v1`.
 * - Central error middleware emits the standard envelope.
 */
export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();

  app.set("trust proxy", 1);

  // --- Security / protocol middleware ---
  app.use(helmet());

  const corsOrigins = config.CORS_ORIGINS.includes("*") ? true : config.CORS_ORIGINS;
  app.use(cors({ origin: corsOrigins }));

  // --- Request id + logging ---
  app.use(requestIdMiddleware);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.requestId ?? "unknown",
      customLogLevel: (req, res, err) => {
        if (!err && res.statusCode >= 400 && res.statusCode < 500) return "warn";
        if (!err && res.statusCode >= 500) return "error";
        return "info";
      },
    }),
  );

  // --- Parsers (malformed JSON → 400 via the error handler) ---
  app.use(express.json({ limit: "1mb" }));

  // --- Strict routing: no implicit trailing-slash tolerance ---
  app.set("strict routing", true);

  // --- Versioned routes ---
  const v1 = express.Router();
  v1.use("/health", createHealthRouter(options.probes ?? []));
  v1.use("/auth", createAuthRouter());
  v1.use("/media", createMediaRouter());
  v1.use("/profile", createProfileRouter());
  v1.use("/skills", createSkillsRouter());
  v1.use("/gigs", createGigsRouter());
  v1.use("/contracts", createContractsRouter());
  v1.use("/reviews", createReviewsRouter());
  v1.use("/talents", createTalentsRouter());
  v1.use("/chat", createChatRouter());
  v1.use("/currencies", createCurrenciesRouter());
  app.use("/v1", v1);

  // --- 404 for unknown routes incl. trailing-slash variants (NFR-2) ---
  app.use((req, _res, next) => {
    next(new NotFound(`Route not found: ${req.method} ${req.originalUrl}`));
  });

  // --- Central error handler ---
  app.use(errorMiddleware);

  return app;
}
