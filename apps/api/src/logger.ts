import { createRequire } from "node:module";
import { config } from "@pahoy/config";

const require = createRequire(import.meta.url);
const pino = require("pino");

/** Structured logger bound to the configured LOG_LEVEL. */
export const logger = pino({
  level: config.LOG_LEVEL,
  base: { service: "pahoy-api" },
});
