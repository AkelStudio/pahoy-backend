import { createServer } from "node:http";
import { config } from "@pahoy/config";
import { createGateway } from "./server.js";
import { configureRedisAdapter } from "./redis-adapter.js";

const httpServer = createServer();
const gateway = await createGateway({ httpServer });
const closeRedis = configureRedisAdapter(gateway.io, config.REDIS_URL);

httpServer.listen(config.GATEWAY_PORT, () => {
  console.info(`pahoy-gateway listening on :${config.GATEWAY_PORT}`);
});

async function shutdown(): Promise<void> {
  await closeRedis();
  await gateway.close();
  httpServer.close();
  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
