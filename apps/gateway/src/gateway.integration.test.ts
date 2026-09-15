import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { io as ioClient, type Socket } from "socket.io-client";
import jsonwebtoken from "jsonwebtoken";
import { prisma } from "@pahoy/db";
import { config } from "@pahoy/config";
import { createGateway, socketRoom, type Gateway } from "./server.js";
import { configureRedisAdapter } from "./redis-adapter.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

let memberA = "";
let memberB = "";
let outsider = "";
let roomId = "";

let serverA: HttpServer;
let serverB: HttpServer;
let gatewayA: Gateway;
let gatewayB: Gateway;
let closeRedisA: (() => Promise<void>) | undefined;
let closeRedisB: (() => Promise<void>) | undefined;

function signToken(userId: string, typ: "access" | "temp" = "access"): string {
  return jsonwebtoken.sign({ sub: userId, username: "tester", typ }, config.JWT_SECRET, {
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

async function listen(server: HttpServer): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return `http://localhost:${port}`;
}

beforeAll(async () => {
  // Fixtures: two members of one room + a non-member.
  const suffix = uniq();
  const a = await prisma.user.create({
    data: { username: `gw-a-${suffix}`, email: `gw-a-${suffix}@example.com`, passwordHash: "!" },
  });
  const b = await prisma.user.create({
    data: { username: `gw-b-${suffix}`, email: `gw-b-${suffix}@example.com`, passwordHash: "!" },
  });
  const c = await prisma.user.create({
    data: { username: `gw-c-${suffix}`, email: `gw-c-${suffix}@example.com`, passwordHash: "!" },
  });
  memberA = a.id;
  memberB = b.id;
  outsider = c.id;

  const room = await prisma.chatRoom.create({ data: { name: "gw-room" } });
  roomId = room.id;
  await prisma.chatRoomParticipant.createMany({
    data: [
      { roomId, userId: memberA },
      { roomId, userId: memberB },
    ],
  });

  // Two replicas sharing the Redis adapter (design §6 fan-out).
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
  // Close the gateways first so the adapter shuts down before its Redis clients.
  await gatewayA?.close();
  await gatewayB?.close();
  await closeRedisA?.();
  await closeRedisB?.();
  serverA?.close();
  serverB?.close();

  await prisma.chatRoomParticipant.deleteMany({ where: { roomId } });
  await prisma.chatRoom.deleteMany({ where: { id: roomId } });
  await prisma.user.deleteMany({ where: { id: { in: [memberA, memberB, outsider] } } });
  await prisma.$disconnect();
});

describe("handshake (io.use JWT)", () => {
  it("rejects a connection without a token", async () => {
    const url = `http://localhost:${(serverA.address() as AddressInfo).port}`;
    await expect(connect(url, "")).rejects.toThrow(/unauthorized/i);
  });

  it("rejects an invalid token", async () => {
    const url = `http://localhost:${(serverA.address() as AddressInfo).port}`;
    await expect(connect(url, "not-a-jwt")).rejects.toThrow(/unauthorized/i);
  });

  it("rejects a temp (2FA) token — only access tokens are valid", async () => {
    const url = `http://localhost:${(serverA.address() as AddressInfo).port}`;
    await expect(connect(url, signToken(memberA, "temp"))).rejects.toThrow(/unauthorized/i);
  });

  it("accepts a valid access token", async () => {
    const url = `http://localhost:${(serverA.address() as AddressInfo).port}`;
    const socket = await connect(url, signToken(memberA));
    expect(socket.connected).toBe(true);
    socket.disconnect();
  });
});

describe("room:join / room:leave membership", () => {
  it("allows a member to join and leave", async () => {
    const url = `http://localhost:${(serverA.address() as AddressInfo).port}`;
    const socket = await connect(url, signToken(memberA));

    const join = await emitAck<{ ok: boolean; room?: string }>(socket, "room:join", { roomId });
    expect(join).toEqual({ ok: true, room: roomId });

    const leave = await emitAck<{ ok: boolean }>(socket, "room:leave", { roomId });
    expect(leave.ok).toBe(true);
    socket.disconnect();
  });

  it("rejects a non-member join", async () => {
    const url = `http://localhost:${(serverA.address() as AddressInfo).port}`;
    const socket = await connect(url, signToken(outsider));

    const join = await emitAck<{ ok: boolean; error?: string }>(socket, "room:join", { roomId });
    expect(join).toEqual({ ok: false, error: "forbidden" });
    socket.disconnect();
  });

  it("rejects a malformed join payload", async () => {
    const url = `http://localhost:${(serverA.address() as AddressInfo).port}`;
    const socket = await connect(url, signToken(memberA));
    const join = await emitAck<{ ok: boolean; error?: string }>(socket, "room:join", {});
    expect(join).toEqual({ ok: false, error: "bad_request" });
    socket.disconnect();
  });
});

describe("multi-replica room sharing (Redis adapter)", () => {
  it("a room broadcast on replica A reaches a client on replica B", async () => {
    const portA = (serverA.address() as AddressInfo).port;
    const portB = (serverB.address() as AddressInfo).port;

    const socketA = await connect(`http://localhost:${portA}`, signToken(memberA));
    const socketB = await connect(`http://localhost:${portB}`, signToken(memberB));

    expect((await emitAck<{ ok: boolean }>(socketA, "room:join", { roomId })).ok).toBe(true);
    expect((await emitAck<{ ok: boolean }>(socketB, "room:join", { roomId })).ok).toBe(true);

    // Give the adapter a moment to sync the remote room membership.
    await new Promise((r) => setTimeout(r, 200));

    const received = waitFor<{ content: string }>(socketB, "message:new");
    gatewayA.io.to(socketRoom(roomId)).emit("message:new", { content: "hello-from-A" });

    await expect(received).resolves.toMatchObject({ content: "hello-from-A" });

    socketA.disconnect();
    socketB.disconnect();
  });
});
