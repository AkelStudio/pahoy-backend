import { config } from "@pahoy/config";
import { logger } from "./logger.js";
import { createApp } from "./app.js";
import { closeProbes, defaultProbes } from "./routes/probes.js";

const app = createApp({ probes: defaultProbes() });

const server = app.listen(config.PORT, () => {
  logger.info(`pahoy-api listening on :${config.PORT}`);
});

async function shutdown(signal: string): Promise<void> {
  logger.info(`received ${signal}, shutting down`);
  server.close();
  await closeProbes();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
