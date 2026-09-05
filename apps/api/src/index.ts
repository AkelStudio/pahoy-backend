import { config } from "@pahoy/config";
import { logger } from "./logger.js";
import { createApp } from "./app.js";
import { defaultProbes } from "./routes/probes.js";

const app = createApp({ probes: defaultProbes() });

app.listen(config.PORT, () => {
  logger.info(`pahoy-api listening on :${config.PORT}`);
});