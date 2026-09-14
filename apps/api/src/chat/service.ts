import { randomUUID } from "node:crypto";
import { prisma } from "@pahoy/db";
import { NotFound, Forbidden, Conflict, ValidationError } from "@pahoy/shared";
import { buildPageResult, buildCursorResult, normalizePage, type PageResult, type CursorResult } from "@pahoy/shared/pagination";
import { executeIdempotent, computeRequestHash } from "@pahoy/shared/idempotency";
import { prismaIdempotencyAdapter } from "../idempotency/prisma-adapter.js";
import type { ChatMessageSendRequest } from "@pahoy/shared/schemas";

export interface ChatRoomResponse {
  id: string;
  name: string;
  gigId: string | null;
  clientUserId: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MessageResponse {
  id: string;
  roomId: string;
  contractId: string | null;
  senderId: string;
  senderUsername: string;
  content: string;
  attachment: string | null;
  createdAt: string;
}

type RoomRow = {
  id: string;
  name: string;
  gigId: string | null;
  clientUserId: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};

type MessageRow = {
  id: string;
  roomId: string;
  contractId: string | null;
  senderId: string;
  content: string;
  attachment: string | null;
  createdAt: Date;
  sender: { username: string };
};

function serializeRoom(r: RoomRow): ChatRoomResponse {
  return {
    id: r.id,
    name: r.name,
    gigId: r.gigId,
    clientUserId: r.clientUserId,
    isActive: r.isActive,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function serializeMessage(m: MessageRow): MessageResponse {
  return {
    id: m.id,
    roomId: m.roomId,
    contractId: m.contractId,
    senderId: m.senderId,
    senderUsername: m.sender.username,
    content: m.content,
    attachment: m.attachment,
    createdAt: m.createdAt.toISOString(),
  };
}

/** Ensure the caller is a participant of the room (F-CHAT-3/4). */
async function requireParticipant(userId: string, roomId: string): Promise<void> {
  const room = await prisma.chatRoom.findUnique({ where: { id: roomId }, select: { id: true } });
  if (!room) throw new NotFound("Room not found");
  const member = await prisma.chatRoomParticipant.findUnique({
    where: { roomId_userId: { roomId, userId } },
  });
  if (!member) throw new Forbidden("Not a participant in this room");
}

/** F-CHAT-1: rooms the caller belongs to (page-number). */
export async function listRooms(
  userId: string,
  page = 1,
  pageSize?: number,
): Promise<PageResult<ChatRoomResponse>> {
  const { page: p, pageSize: size, offset } = normalizePage({ page, pageSize });
  const where = { participants: { some: { userId } } };
  const total = await prisma.chatRoom.count({ where });
  const rows = await prisma.chatRoom.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    skip: offset,
    take: size,
  });
  return buildPageResult(rows.map(serializeRoom), total, p, size);
}

export interface CreateRoomResult {
  statusCode: number;
  body: ChatRoomResponse;
}

/**
 * F-CHAT-2: create or retrieve the single room per Gig+client pair. The
 * requester is stored as `clientUser`; the room contains the requester and the
 * gig's owner. Talent cannot create a room for their own gig → 403.
 * `Idempotency-Key` supported; the compound unique guarantees one room per pair.
 */
export async function createRoom(
  userId: string,
  gigId: string,
  idempotencyKey?: string,
): Promise<CreateRoomResult> {
  const run = async (): Promise<CreateRoomResult> => {
    const gig = await prisma.gig.findUnique({
      where: { id: gigId },
      include: { talent: { select: { profile: { select: { userId: true } } } } },
    });
    if (!gig) throw new NotFound("Gig not found");

    const ownerUserId = gig.talent.profile.userId;
    if (ownerUserId === userId) {
      throw new Forbidden("A talent cannot create a room for their own gig");
    }

    const existing = await prisma.chatRoom.findFirst({ where: { gigId, clientUserId: userId } });
    if (existing) return { statusCode: 200, body: serializeRoom(existing) };

    try {
      const room = await prisma.$transaction(async (tx) => {
        const created = await tx.chatRoom.create({
          data: { name: gig.name, gigId, clientUserId: userId },
        });
        await tx.chatRoomParticipant.createMany({
          data: [
            { roomId: created.id, userId },
            { roomId: created.id, userId: ownerUserId },
          ],
        });
        return created;
      });
      return { statusCode: 201, body: serializeRoom(room) };
    } catch (err) {
      // Concurrent create won the unique (gigId, clientUserId) → return theirs.
      if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "P2002") {
        const winner = await prisma.chatRoom.findFirst({ where: { gigId, clientUserId: userId } });
        if (winner) return { statusCode: 200, body: serializeRoom(winner) };
      }
      throw err;
    }
  };

  if (!idempotencyKey) return run();

  const result = await executeIdempotent({
    key: idempotencyKey,
    userId,
    operation: "chat.room.create",
    requestHash: computeRequestHash({ gigId }),
    adapter: prismaIdempotencyAdapter,
    run: async () => {
      const r = await run();
      return { statusCode: r.statusCode, body: r.body };
    },
  });
  return { statusCode: result.statusCode, body: result.body as ChatRoomResponse };
}

const DEFAULT_MESSAGE_PAGE_SIZE = 20;
const MAX_MESSAGE_PAGE_SIZE = 100;

/**
 * F-CHAT-3: messages for a room, newest-first, `afterId` cursor. Uses a
 * (createdAt, id) keyset so ordering is genuinely newest-first; `afterId` is
 * the last message the client already has. Participants only.
 */
export async function listMessages(
  userId: string,
  roomId: string,
  afterId?: string,
  pageSize?: number,
): Promise<CursorResult<MessageResponse>> {
  await requireParticipant(userId, roomId);

  const size = Math.min(
    Number.isInteger(pageSize) && (pageSize as number) > 0 ? (pageSize as number) : DEFAULT_MESSAGE_PAGE_SIZE,
    MAX_MESSAGE_PAGE_SIZE,
  );

  const where: Record<string, unknown> = { roomId };
  if (afterId) {
    const anchor = await prisma.message.findFirst({ where: { id: afterId, roomId } });
    if (!anchor) throw new NotFound("Message not found");
    // Rows strictly older than the anchor in (createdAt DESC, id DESC) order.
    where.OR = [
      { createdAt: { lt: anchor.createdAt } },
      { createdAt: anchor.createdAt, id: { lt: anchor.id } },
    ];
  }

  const rows = await prisma.message.findMany({
    where,
    include: { sender: { select: { username: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: size + 1,
  });

  return buildCursorResult(rows.map(serializeMessage), size);
}

export interface SendMessageResult {
  statusCode: number;
  body: MessageResponse;
}

/**
 * F-CHAT-4: send a message. Sender is server-derived; `contract` must belong to
 * the room's gig; `messageId` dedupes (a repeated id returns the stored message
 * without inserting). Participants only; `Idempotency-Key` supported.
 */
export async function sendMessage(
  userId: string,
  roomId: string,
  input: ChatMessageSendRequest,
  idempotencyKey?: string,
): Promise<SendMessageResult> {
  const run = async (): Promise<SendMessageResult> => {
    await requireParticipant(userId, roomId);

    const room = await prisma.chatRoom.findUnique({ where: { id: roomId }, select: { gigId: true } });
    if (!room) throw new NotFound("Room not found");

    // The contract (if any) must belong to the room's gig (F-CHAT-4).
    if (input.contract) {
      const contract = await prisma.contract.findUnique({
        where: { id: input.contract },
        select: { gigId: true },
      });
      if (!contract || contract.gigId !== room.gigId) {
        throw new ValidationError({ contract: ["must belong to the room's gig"] });
      }
    }

    const messageId = input.messageId ?? randomUUID();

    // messageId dedupe (F-CHAT-4 AC): never double-insert.
    const existing = await prisma.message.findUnique({
      where: { messageId },
      include: { sender: { select: { username: true } } },
    });
    if (existing) {
      if (existing.roomId !== roomId) {
        throw new Conflict("messageId already used in another room");
      }
      return { statusCode: 200, body: serializeMessage(existing) };
    }

    const created = await prisma.message.create({
      data: {
        messageId,
        roomId,
        senderId: userId,
        contractId: input.contract ?? null,
        content: input.content,
        attachment: input.attachment ?? null,
      },
      include: { sender: { select: { username: true } } },
    });
    return { statusCode: 201, body: serializeMessage(created) };
  };

  if (!idempotencyKey) return run();

  const result = await executeIdempotent({
    key: idempotencyKey,
    userId,
    operation: "chat.message.send",
    requestHash: computeRequestHash({ roomId, ...input }),
    adapter: prismaIdempotencyAdapter,
    run: async () => {
      const r = await run();
      return { statusCode: r.statusCode, body: r.body };
    },
  });
  return { statusCode: result.statusCode, body: result.body as MessageResponse };
}