import { prisma } from "./client.js";
import type { ChatStore, NewChatMessage, StoredChatMessage } from "@pahoy/shared/chat";

/** Prisma row shape for a Message with its sender's username. */
interface MessageWithSender {
  id: string;
  roomId: string;
  contractId: string | null;
  senderId: string;
  content: string;
  attachment: string | null;
  createdAt: Date;
  sender: { username: string };
}

function toStored(m: MessageWithSender): StoredChatMessage {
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

const withSender = { sender: { select: { username: true } } } as const;

/**
 * Prisma-backed `ChatStore` for the shared `sendChatMessage` core (design §5.13).
 * Shared by the REST API and the Socket.IO gateway.
 */
export const prismaChatStore: ChatStore = {
  async isParticipant(userId, roomId) {
    const row = await prisma.chatRoomParticipant.findUnique({
      where: { roomId_userId: { roomId, userId } },
      select: { roomId: true },
    });
    return row !== null;
  },

  async getRoom(roomId) {
    const room = await prisma.chatRoom.findUnique({
      where: { id: roomId },
      select: { gigId: true },
    });
    return room ? { found: true, gigId: room.gigId } : { found: false, gigId: null };
  },

  async contractBelongsToGig(contractId, gigId) {
    if (!gigId) return false;
    const contract = await prisma.contract.findUnique({
      where: { id: contractId },
      select: { gigId: true },
    });
    return contract !== null && contract.gigId === gigId;
  },

  async findMessageByMessageId(messageId) {
    const m = await prisma.message.findUnique({ where: { messageId }, include: withSender });
    return m ? toStored(m) : null;
  },

  async createMessage(data: NewChatMessage) {
    const m = await prisma.message.create({
      data: {
        messageId: data.messageId,
        roomId: data.roomId,
        senderId: data.senderId,
        contractId: data.contractId,
        content: data.content,
        attachment: data.attachment,
      },
      include: withSender,
    });
    return toStored(m);
  },
};
