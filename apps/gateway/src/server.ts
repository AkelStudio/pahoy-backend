import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { prisma, prismaChatStore } from "@pahoy/db";
import { sendChatMessage, type StoredChatMessage } from "@pahoy/shared/chat";
import { socketMessageSendSchema, socketRoomPayloadSchema } from "@pahoy/shared/schemas";
import { AppError } from "@pahoy/shared";
import { verifyAccessToken, type AccessTokenPayload } from "./jwt.js";

export type MembershipCheck = (userId: string, roomId: string) => Promise<boolean>;

/** Default membership check against `ChatRoomParticipant` (design §6). */
const defaultMembershipCheck: MembershipCheck = async (userId, roomId) => {
  const row = await prisma.chatRoomParticipant.findUnique({
    where: { roomId_userId: { roomId, userId } },
  });
  return row !== null;
};

export type AckErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "validation_error"
  | "internal_error";

export interface GatewayAck {
  ok: boolean;
  room?: string;
  error?: AckErrorCode;
  message?: StoredChatMessage;
  replayed?: boolean;
}

export interface CreateGatewayOptions {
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

/** Map an AppError to the socket ack error code. */
function ackErrorFor(err: unknown): AckErrorCode {
  if (err instanceof AppError) {
    switch (err.status) {
      case 400:
        return "bad_request";
      case 401:
        return "unauthorized";
      case 403:
        return "forbidden";
      case 404:
        return "not_found";
      case 409:
        return "conflict";
      case 422:
        return "validation_error";
      default:
        return "internal_error";
    }
  }
  return "internal_error";
}

/**
 * Build the Socket.IO gateway (design §6):
 * - JWT handshake;
 * - `room:join`/`room:leave` with DB membership check;
 * - `message:send` → shared `sendChatMessage` core (same validations as REST),
 *   ack with the stored message + `message:new` fan-out to the room;
 * - `typing:start`/`typing:stop` relayed to the room (excluding the sender);
 * - `presence:update` broadcast per room.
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
    socket.data.rooms = new Set<string>();
    next();
  });

  async function broadcastPresence(roomId: string): Promise<void> {
    const sockets = await io.in(socketRoom(roomId)).fetchSockets();
    const users = Array.from(new Set(sockets.map((s) => String(s.data.userId))));
    io.to(socketRoom(roomId)).emit("presence:update", { roomId, users });
  }

  io.on("connection", (socket) => {
    const userId = socket.data.userId as string;
    const joinedRooms = socket.data.rooms as Set<string>;

    socket.on("room:join", async (payload: unknown, ack?: (r: GatewayAck) => void) => {
      const parsed = socketRoomPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: "bad_request" });
        return;
      }
      const { roomId } = parsed.data;
      if (!(await isMember(userId, roomId))) {
        ack?.({ ok: false, error: "forbidden" });
        return;
      }
      await socket.join(socketRoom(roomId));
      joinedRooms.add(roomId);
      ack?.({ ok: true, room: roomId });
      await broadcastPresence(roomId);
    });

    socket.on("room:leave", async (payload: unknown, ack?: (r: GatewayAck) => void) => {
      const parsed = socketRoomPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: "bad_request" });
        return;
      }
      const { roomId } = parsed.data;
      await socket.leave(socketRoom(roomId));
      joinedRooms.delete(roomId);
      ack?.({ ok: true, room: roomId });
      await broadcastPresence(roomId);
    });

    socket.on("message:send", async (payload: unknown, ack?: (r: GatewayAck) => void) => {
      const parsed = socketMessageSendSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: "bad_request" });
        return;
      }
      try {
        const { replayed, message } = await sendChatMessage(prismaChatStore, userId, {
          messageId: parsed.data.messageId,
          roomId: parsed.data.roomId,
          content: parsed.data.content,
          contract: parsed.data.contractId,
          attachment: parsed.data.attachment,
        });
        ack?.({ ok: true, replayed, message });
        io.to(socketRoom(message.roomId)).emit("message:new", message);
      } catch (err) {
        ack?.({ ok: false, error: ackErrorFor(err) });
      }
    });

    socket.on("typing:start", async (payload: unknown, ack?: (r: GatewayAck) => void) => {
      const parsed = socketRoomPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: "bad_request" });
        return;
      }
      if (!(await isMember(userId, parsed.data.roomId))) {
        ack?.({ ok: false, error: "forbidden" });
        return;
      }
      socket.to(socketRoom(parsed.data.roomId)).emit("typing:start", { roomId: parsed.data.roomId, userId });
      ack?.({ ok: true, room: parsed.data.roomId });
    });

    socket.on("typing:stop", async (payload: unknown, ack?: (r: GatewayAck) => void) => {
      const parsed = socketRoomPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: "bad_request" });
        return;
      }
      if (!(await isMember(userId, parsed.data.roomId))) {
        ack?.({ ok: false, error: "forbidden" });
        return;
      }
      socket.to(socketRoom(parsed.data.roomId)).emit("typing:stop", { roomId: parsed.data.roomId, userId });
      ack?.({ ok: true, room: parsed.data.roomId });
    });

    socket.on("disconnect", () => {
      for (const roomId of joinedRooms) {
        void broadcastPresence(roomId);
      }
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
