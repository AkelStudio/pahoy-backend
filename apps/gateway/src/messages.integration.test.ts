import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { io as ioClient, type Socket } from "socket.io-client";
import jsonwebtoken from "jsonwebtoken";
import { prisma } from "@pahoy/db";
import { config } from "@pahoy/config";
import { createGateway, type Gateway, type GatewayAck } from "./server.js";
import { configureRedisAdapter } from "./redis-adapter.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

let memberA = "";
let memberB = "";
let outsider = "";
let roomId = "";
let gigId = "";
let contractId = "";

let serverA: HttpServer;
let serverB: HttpServer;
let gatewayA: Gateway;
let gatewayB: Gateway;
let closeRedisA: (() => Promise<void>) | undefined;
let closeRedisB: (() => Promise<void>) | undefined;

function signToken(userId: string): string {
  return jsonwebtoken.sign({ sub: userId, username: "tester", typ: "access" }, config.JWT_SECRET, {
    expiresIn: 900,
    issuer: "pahoy-api",
  });
}

function connect(url: string, token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(url, {
      auth: { token },
      reconnection: false,
      transports: ["websocket"],
      forceNew: true,
    });
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", (err) => reject(err));
  });
}

function emitAck<T>(socket: Socket, event: string, payload: unknown): Promise<T> {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

function waitFor<T>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve) => socket.once(event, resolve));
}

const urlA = (): string => `http://localhost:${(serverA.address() as AddressInfo).port}`;
const urlB = (): string => `http://localhost:${(serverB.address() as AddressInfo).port}`;

async function listen(server: HttpServer): Promise<void> {
  await new Promise<void>((resolve) => server.listen(0, resolve));
}

beforeAll(async () => {
  const suffix = uniq();
  const a = await prisma.user.create({
    data: { username: `m-a-${suffix}`, email: `m-a-${suffix}@example.com`, passwordHash: "!" },
  });
  const b = await prisma.user.create({
    data: { username: `m-b-${suffix}`, email: `m-b-${suffix}@example.com`, passwordHash: "!" },
  });
  const c = await prisma.user.create({
    data: { username: `m-c-${suffix}`, email: `m-c-${suffix}@example.com`, passwordHash: "!" },
  });
  memberA = a.id;
  memberB = b.id;
  outsider = c.id;

  const profileA = await prisma.profile.create({ data: { userId: memberA } });
  const talentA = await prisma.talentProfile.create({ data: { profileId: profileA.id } });
  const gig = await prisma.gig.create({
    data: { talentId: talentA.id, name: "gw-gig", description: "d", price: 100, priceType: "Fixed" },
  });
  gigId = gig.id;

  const room = await prisma.chatRoom.create({ data: { name: "gw-msg-room", gigId, clientUserId: memberB } });
  roomId = room.id;
  await prisma.chatRoomParticipant.createMany({
    data: [
      { roomId, userId: memberA },
      { roomId, userId: memberB },
    ],
  });

  const contract = await prisma.contract.create({ data: { gigId, priceType: "Fixed" } });
  contractId = contract.id;

  serverA = createServer();
  serverB = createServer();
  gatewayA = await createGateway({
    httpServer: serverA,
    configureAdapter: (io) => {
      closeRedisA = configureRedisAdapter(io, REDIS_URL);
    },
  });
  gatewayB = await createGateway({
    httpServer: serverB,
    configureAdapter: (io) => {
      closeRedisB = configureRedisAdapter(io, REDIS_URL);
    },
  });
  await listen(serverA);
  await listen(serverB);
});

afterAll(async () => {
  await gatewayA?.close();
  await gatewayB?.close();
  await closeRedisA?.();
  await closeRedisB?.();
  serverA?.close();
  serverB?.close();

  await prisma.message.deleteMany({ where: { roomId } });
  await prisma.contract.deleteMany({ where: { gigId } });
  await prisma.chatRoomParticipant.deleteMany({ where: { roomId } });
  await prisma.chatRoom.deleteMany({ where: { id: roomId } });
  await prisma.gig.deleteMany({ where: { id: gigId } });
  await prisma.talentProfile.deleteMany({ where: { profile: { userId: memberA } } });
  await prisma.profile.deleteMany({ where: { userId: { in: [memberA, memberB, outsider] } } });
  await prisma.user.deleteMany({ where: { id: { in: [memberA, memberB, outsider] } } });
  await prisma.$disconnect();
});

describe("message:send", () => {
  it("stores the message, acks it, and fans out message:new to the room", async () => {
    const socketA = await connect(urlA(), signToken(memberA));
    const socketB = await connect(urlA(), signToken(memberB));
    await emitAck(socketA, "room:join", { roomId });
    await emitAck(socketB, "room:join", { roomId });

    const incoming = waitFor<{ content: string; senderId: string }>(socketB, "message:new");
    const ack = await emitAck<GatewayAck>(socketA, "message:send", {
      messageId: crypto.randomUUID(),
      roomId,
      content: "hello over sockets",
    });

    expect(ack.ok).toBe(true);
    expect(ack.replayed).toBe(false);
    expect(ack.message).toMatchObject({ roomId, senderId: memberA, content: "hello over sockets" });
    await expect(incoming).resolves.toMatchObject({ content: "hello over sockets", senderId: memberA });

    socketA.disconnect();
    socketB.disconnect();
  });

  it("dedupes by messageId (ack marks replayed, no second row)", async () => {
    const socket = await connect(urlA(), signToken(memberA));
    await emitAck(socket, "room:join", { roomId });

    const messageId = crypto.randomUUID();
    const first = await emitAck<GatewayAck>(socket, "message:send", { messageId, roomId, content: "dedupe" });
    expect(first.ok).toBe(true);
    expect(first.replayed).toBe(false);

    const second = await emitAck<GatewayAck>(socket, "message:send", {
      messageId,
      roomId,
      content: "dedupe",
    });
    expect(second.ok).toBe(true);
    expect(second.replayed).toBe(true);
    expect(second.message?.id).toBe(first.message?.id);

    const count = await prisma.message.count({ where: { messageId } });
    expect(count).toBe(1);

    socket.disconnect();
  });

  it("rejects a contract that is not the room's gig", async () => {
    // A second gig + contract that does NOT match this room.
    const otherProfile = await prisma.profile.findUniqueOrThrow({ where: { userId: memberA } });
    const otherTalent = await prisma.talentProfile.findUniqueOrThrow({
      where: { profileId: otherProfile.id },
    });
    const otherGig = await prisma.gig.create({
      data: { talentId: otherTalent.id, name: "other", description: "d", price: 1, priceType: "Fixed" },
    });
    const otherContract = await prisma.contract.create({ data: { gigId: otherGig.id, priceType: "Fixed" } });

    const socket = await connect(urlA(), signToken(memberA));
    await emitAck(socket, "room:join", { roomId });

    const messageId = crypto.randomUUID();
    const ack = await emitAck<GatewayAck>(socket, "message:send", {
      messageId,
      roomId,
      content: "bad contract",
      contractId: otherContract.id,
    });
    expect(ack).toEqual({ ok: false, error: "validation_error" });
    expect(await prisma.message.count({ where: { messageId } })).toBe(0);

    // The matching contract is accepted.
    const good = await emitAck<GatewayAck>(socket, "message:send", {
      messageId: crypto.randomUUID(),
      roomId,
      content: "good contract",
      contractId,
    });
    expect(good.ok).toBe(true);
    expect(good.message?.contractId).toBe(contractId);

    socket.disconnect();
    await prisma.contract.deleteMany({ where: { gigId: otherGig.id } });
    await prisma.gig.deleteMany({ where: { id: otherGig.id } });
  });

  it("rejects a non-participant", async () => {
    const socket = await connect(urlA(), signToken(outsider));
    const ack = await emitAck<GatewayAck>(socket, "message:send", {
      messageId: crypto.randomUUID(),
      roomId,
      content: "intruder",
    });
    expect(ack).toEqual({ ok: false, error: "forbidden" });
    socket.disconnect();
  });

  it("rejects a malformed payload", async () => {
    const socket = await connect(urlA(), signToken(memberA));
    const ack = await emitAck<GatewayAck>(socket, "message:send", { roomId, content: "no messageId" });
    expect(ack).toEqual({ ok: false, error: "bad_request" });
    socket.disconnect();
  });
});

describe("typing + presence", () => {
  it("relays typing:start to other members (not the sender)", async () => {
    const socketA = await connect(urlA(), signToken(memberA));
    const socketB = await connect(urlA(), signToken(memberB));
    await emitAck(socketA, "room:join", { roomId });
    await emitAck(socketB, "room:join", { roomId });

    let senderGotIt = false;
    socketA.on("typing:start", () => {
      senderGotIt = true;
    });

    const receiver = waitFor<{ roomId: string; userId: string }>(socketB, "typing:start");
    const ack = await emitAck<GatewayAck>(socketA, "typing:start", { roomId });
    expect(ack.ok).toBe(true);
    await expect(receiver).resolves.toEqual({ roomId, userId: memberA });
    await new Promise((r) => setTimeout(r, 50));
    expect(senderGotIt).toBe(false);

    socketA.disconnect();
    socketB.disconnect();
  });

  it("broadcasts presence:update with the room's users on join", async () => {
    const socketA = await connect(urlA(), signToken(memberA));
    const socketB = await connect(urlA(), signToken(memberB));
    await emitAck(socketA, "room:join", { roomId });

    // Presence is eventually consistent (each join/leave re-broadcasts), so wait
    // for a payload that includes BOTH members rather than the first one.
    const seenBoth = new Promise<{ roomId: string; users: string[] }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("presence never included both members")), 2000);
      socketB.on("presence:update", (p: { roomId: string; users: string[] }) => {
        if (p.users.includes(memberA) && p.users.includes(memberB)) {
          clearTimeout(timer);
          resolve(p);
        }
      });
    });

    await emitAck(socketB, "room:join", { roomId });
    const payload = await seenBoth;
    expect(payload.roomId).toBe(roomId);

    socketA.disconnect();
    socketB.disconnect();
  });
});

describe("multi-replica message fan-out (Redis adapter)", () => {
  it("a message sent on replica A reaches a member on replica B", async () => {
    const socketA = await connect(urlA(), signToken(memberA));
    const socketB = await connect(urlB(), signToken(memberB));
    expect((await emitAck<GatewayAck>(socketA, "room:join", { roomId })).ok).toBe(true);
    expect((await emitAck<GatewayAck>(socketB, "room:join", { roomId })).ok).toBe(true);

    await new Promise((r) => setTimeout(r, 200)); // let the adapter sync membership

    const incoming = waitFor<{ content: string }>(socketB, "message:new");
    const ack = await emitAck<GatewayAck>(socketA, "message:send", {
      messageId: crypto.randomUUID(),
      roomId,
      content: "cross-replica",
    });
    expect(ack.ok).toBe(true);
    await expect(incoming).resolves.toMatchObject({ content: "cross-replica" });

    socketA.disconnect();
    socketB.disconnect();
  });
});
