import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { prisma } from "@pahoy/db";
import { verifyAccessToken, type AccessTokenPayload } from "./jwt.js";

export type MembershipCheck = (userId: string, roomId: string) => Promise<boolean>;

/** Default membership check against `ChatRoomParticipant` (design §6). */
const defaultMembershipCheck: MembershipCheck = async (userId, roomId) => {
  const row = await prisma.chatRoomParticipant.findUnique({
    where: { roomId_userId: { roomId, userId } },
  });
  return row !== null;
};

export interface GatewayAck {
  ok: boolean;
  room?: string;
  error?: "bad_request" | "forbidden" | "unauthorized";
}

export interface CreateGatewayOptions {
  /** Existing HTTP server to attach to; omit for a standalone server. */
  httpServer?: HttpServer;
  /** Adapter setup (e.g. Redis) run before the gateway is returned. */
  configureAdapter?: (io: Server) => Promise<void> | void;
  /** Injectable for tests. */
  membershipCheck?: MembershipCheck;
  verifyToken?: (token: string) => AccessTokenPayload | null;
}

export interface Gateway {
  io: Server;
  close: () => Promise<void>;
}

export const socketRoom = (roomId: string): string => `room:${roomId}`;

/**
 * Build the Socket.IO gateway: JWT handshake + `room:join`/`room:leave` with a
 * DB membership check (design §6, T22). Adapter (Redis) is injected so tests can
 * run with or without it.
 */
export async function createGateway(options: CreateGatewayOptions = {}): Promise<Gateway> {
  const io = options.httpServer ? new Server(options.httpServer) : new Server();
  const verifyToken = options.verifyToken ?? verifyAccessToken;
  const isMember = options.membershipCheck ?? defaultMembershipCheck;

  io.use((socket, next) => {
    const token: unknown = socket.handshake.auth?.token;
    if (typeof token !== "string" || token.length === 0) {
      next(new Error("unauthorized"));
      return;
    }
    const payload = verifyToken(token);
    if (!payload) {
      next(new Error("unauthorized"));
      return;
    }
    socket.data.userId = payload.sub;
    socket.data.username = payload.username;
    next();
  });

  io.on("connection", (socket) => {
    const userId = socket.data.userId as string;

    socket.on("room:join", async (payload: { roomId?: unknown } | undefined, ack?: (r: GatewayAck) => void) => {
      const roomId = payload?.roomId;
      if (typeof roomId !== "string" || roomId.length === 0) {
        ack?.({ ok: false, error: "bad_request" });
        return;
      }
      const member = await isMember(userId, roomId);
      if (!member) {
        ack?.({ ok: false, error: "forbidden" });
        return;
      }
      await socket.join(socketRoom(roomId));
      ack?.({ ok: true, room: roomId });
    });

    socket.on("room:leave", async (payload: { roomId?: unknown } | undefined, ack?: (r: GatewayAck) => void) => {
      const roomId = payload?.roomId;
      if (typeof roomId !== "string" || roomId.length === 0) {
        ack?.({ ok: false, error: "bad_request" });
        return;
      }
      await socket.leave(socketRoom(roomId));
      ack?.({ ok: true, room: roomId });
    });
  });

  if (options.configureAdapter) {
    await options.configureAdapter(io);
  }

  return {
    io,
    close: () =>
      new Promise<void>((resolve) => {
        io.close(() => resolve());
      }),
  };
}