import { Router } from "express";
import {
  chatRoomCreateRequestSchema,
  chatMessageSendRequestSchema,
  chatMessagesQuerySchema,
  uuidSchema,
} from "@pahoy/shared/schemas";
import { fromZodError, HEADERS } from "@pahoy/shared";
import { createRoom, listRooms, listMessages, sendMessage } from "../chat/service.js";
import { requireAuth } from "../middleware/auth.js";

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}
function num(v: unknown): number | undefined {
  return typeof v === "string" && v.length > 0 ? Number(v) : undefined;
}

export function createChatRouter(): Router {
  const router = Router();

  /** GET /v1/chat/rooms — rooms the caller belongs to (F-CHAT-1). */
  router.get("/rooms", requireAuth, async (req, res, next) => {
    try {
      const result = await listRooms(req.userId!, num(req.query.page) ?? 1, num(req.query.pageSize));
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/chat/rooms/create — one room per Gig+client pair (F-CHAT-2). */
  router.post("/rooms/create", requireAuth, async (req, res, next) => {
    try {
      const parsed = chatRoomCreateRequestSchema.safeParse(req.body);
      if (!parsed.success) throw fromZodError(parsed.error);
      const idempotencyKey = str(req.get(HEADERS.idempotencyKey));
      const result = await createRoom(req.userId!, parsed.data.gig, idempotencyKey);
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  /** GET /v1/chat/rooms/:roomId/messages — newest-first `afterId` cursor (F-CHAT-3). */
  router.get("/rooms/:roomId/messages", requireAuth, async (req, res, next) => {
    try {
      const idParsed = uuidSchema.safeParse(req.params.roomId);
      if (!idParsed.success) throw fromZodError(idParsed.error);
      const qParsed = chatMessagesQuerySchema.safeParse(req.query);
      if (!qParsed.success) throw fromZodError(qParsed.error);
      const result = await listMessages(
        req.userId!,
        idParsed.data,
        qParsed.data.afterId,
        qParsed.data.pageSize ? Number(qParsed.data.pageSize) : undefined,
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /** POST /v1/chat/rooms/:roomId/messages — send (F-CHAT-4). */
  router.post("/rooms/:roomId/messages", requireAuth, async (req, res, next) => {
    try {
      const idParsed = uuidSchema.safeParse(req.params.roomId);
      if (!idParsed.success) throw fromZodError(idParsed.error);
      const bodyParsed = chatMessageSendRequestSchema.safeParse(req.body);
      if (!bodyParsed.success) throw fromZodError(bodyParsed.error);
      const idempotencyKey = str(req.get(HEADERS.idempotencyKey));
      const result = await sendMessage(req.userId!, idParsed.data, bodyParsed.data, idempotencyKey);
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
