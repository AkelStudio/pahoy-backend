import { randomUUID } from "node:crypto";
import { Forbidden, NotFound, Conflict, ValidationError } from "../errors/index.js";

/**
 * Chat message send core (design §5.13/§6). Transport-agnostic: the REST route
 * and the Socket.IO gateway both call this so validations cannot drift.
 * The Prisma-backed store is provided by the composition root (`@pahoy/db`).
 */

export const MESSAGE_MAX_LENGTH = 10000;
export const MESSAGE_MIN_LENGTH = 1;

export interface StoredChatMessage {
  id: string;
  roomId: string;
  contractId: string | null;
  senderId: string;
  senderUsername: string;
  content: string;
  attachment: string | null;
  /** ISO-8601. */
  createdAt: string;
}

export interface NewChatMessage {
  messageId: string;
  roomId: string;
  senderId: string;
  contractId: string | null;
  content: string;
  attachment: string | null;
}

/** Minimal store adapter over the chat tables. */
export interface ChatStore {
  isParticipant(userId: string, roomId: string): Promise<boolean>;
  /** `found: false` when the room does not exist. */
  getRoom(roomId: string): Promise<{ found: boolean; gigId: string | null }>;
  contractBelongsToGig(contractId: string, gigId: string | null): Promise<boolean>;
  findMessageByMessageId(messageId: string): Promise<StoredChatMessage | null>;
  createMessage(data: NewChatMessage): Promise<StoredChatMessage>;
}

export interface SendChatMessageInput {
  messageId?: string;
  roomId: string;
  content: string;
  contract?: string;
  attachment?: string;
}

export interface SendChatMessageResult {
  /** True when the same `messageId` was already stored (dedupe hit). */
  replayed: boolean;
  message: StoredChatMessage;
}

/**
 * Validate + persist a chat message. Throws:
 * - `ValidationError` on content length or a contract that isn't the room's gig
 * - `NotFound` when the room does not exist
 * - `Forbidden` when the sender isn't a participant
 * - `Conflict` when the `messageId` was already used in another room
 */
export async function sendChatMessage(
  store: ChatStore,
  senderId: string,
  input: SendChatMessageInput,
): Promise<SendChatMessageResult> {
  const content = input.content?.trim() ?? "";
  if (content.length < MESSAGE_MIN_LENGTH || content.length > MESSAGE_MAX_LENGTH) {
    throw new ValidationError({
      content: [`must be between ${MESSAGE_MIN_LENGTH} and ${MESSAGE_MAX_LENGTH} characters`],
    });
  }

  const participant = await store.isParticipant(senderId, input.roomId);
  const room = await store.getRoom(input.roomId);
  if (!room.found) throw new NotFound("Room not found");
  if (!participant) throw new Forbidden("Not a participant in this room");

  if (input.contract) {
    const ok = await store.contractBelongsToGig(input.contract, room.gigId);
    if (!ok) throw new ValidationError({ contract: ["must belong to the room's gig"] });
  }

  const messageId = input.messageId ?? randomUUID();
  const existing = await store.findMessageByMessageId(messageId);
  if (existing) {
    if (existing.roomId !== input.roomId) {
      throw new Conflict("messageId already used in another room");
    }
    return { replayed: true, message: existing };
  }

  const message = await store.createMessage({
    messageId,
    roomId: input.roomId,
    senderId,
    contractId: input.contract ?? null,
    content,
    attachment: input.attachment ?? null,
  });
  return { replayed: false, message };
}
