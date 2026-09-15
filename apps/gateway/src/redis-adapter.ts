import type { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import { Redis } from "ioredis";

/**
 * Attach the Redis adapter so multiple gateway replicas share rooms/presence
 * (design §6). Returns a cleanup that closes the pub/sub clients.
 */
export function configureRedisAdapter(io: Server, redisUrl: string): () => Promise<void> {
  const pubClient = new Redis(redisUrl);
  const subClient = pubClient.duplicate();
  io.adapter(createAdapter(pubClient, subClient));

  return async () => {
    // The adapter's shutdown may already have closed them; be tolerant.
    try {
      await pubClient.quit();
    } catch {
      /* already closed */
    }
    try {
      await subClient.quit();
    } catch {
      /* already closed */
    }
  };
}
