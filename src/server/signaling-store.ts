import { Redis } from "@upstash/redis";

export interface RoomPeer {
  id: string;
  name: string;
  token: string;
  role: "host" | "guest";
  joinedAt: number;
}

export interface SignalRoom {
  id: string;
  inviteToken: string;
  maxPlayers: 1 | 2 | 3 | 4 | 5 | 6;
  peers: RoomPeer[];
  createdAt: number;
  expiresAt: number;
}

export interface QueuedSignal {
  senderId: string;
  payload: unknown;
  createdAt: number;
}

export interface DiagnosticEvent {
  peerId: string;
  peerName: string;
  role: "host" | "guest";
  category:
    "transport" | "signaling" | "channel" | "game" | "animation" | "error";
  event: string;
  revision?: number;
  details?: Record<string, string | number | boolean | null>;
  clientAt: number;
  serverAt: number;
}

export const ROOM_TTL_SECONDS = 60 * 60;
const ROOM_TOUCH_THRESHOLD_SECONDS = 50 * 60;

interface MemorySignalingStore {
  rooms: Map<string, SignalRoom>;
  signals: Map<string, QueuedSignal[]>;
  diagnostics: Map<string, DiagnosticEvent[]>;
}

const processGlobal = globalThis as typeof globalThis & {
  __kalostSignaling?: MemorySignalingStore;
};
const memoryStore = (processGlobal.__kalostSignaling ??= {
  rooms: new Map<string, SignalRoom>(),
  signals: new Map<string, QueuedSignal[]>(),
  diagnostics: new Map<string, DiagnosticEvent[]>(),
});
const memoryRooms = memoryStore.rooms;
const memorySignals = memoryStore.signals;
const memoryDiagnostics = memoryStore.diagnostics;

const credentials = [
  [process.env.UPSTASH_REDIS_REST_URL, process.env.UPSTASH_REDIS_REST_TOKEN],
  [process.env.UPSTASH_KV_REST_API_URL, process.env.UPSTASH_KV_REST_API_TOKEN],
  [process.env.KV_REST_API_URL, process.env.KV_REST_API_TOKEN],
].find(([url, token]) => url && token);

const redis = credentials
  ? new Redis({ url: credentials[0], token: credentials[1] })
  : null;

const roomKey = (id: string) => `kalost:room:${id}`;
const signalKey = (id: string, peerId: string) =>
  `kalost:signals:${id}:${peerId}`;
const diagnosticKey = (id: string) => `kalost:diagnostics:${id}`;

export async function saveRoom(room: SignalRoom): Promise<void> {
  room.expiresAt = Date.now() + ROOM_TTL_SECONDS * 1000;
  if (redis) await redis.set(roomKey(room.id), room, { ex: ROOM_TTL_SECONDS });
  else memoryRooms.set(room.id, structuredClone(room));
}

export async function touchRoom(room: SignalRoom): Promise<void> {
  if (room.expiresAt - Date.now() <= ROOM_TOUCH_THRESHOLD_SECONDS * 1000)
    await saveRoom(room);
}

export async function getRoom(id: string): Promise<SignalRoom | null> {
  const room = redis
    ? await redis.get<SignalRoom>(roomKey(id))
    : memoryRooms.get(id);
  if (!room || room.expiresAt < Date.now()) {
    memoryRooms.delete(id);
    for (const key of memorySignals.keys())
      if (key.startsWith(`kalost:signals:${id}:`)) memorySignals.delete(key);
    memoryDiagnostics.delete(id);
    return null;
  }
  return structuredClone(room);
}

export async function pushDiagnostic(
  roomId: string,
  event: DiagnosticEvent,
): Promise<void> {
  const key = diagnosticKey(roomId);
  if (redis) {
    await redis.rpush(key, JSON.stringify(event));
    await redis.ltrim(key, -500, -1);
    await redis.expire(key, ROOM_TTL_SECONDS);
    return;
  }
  memoryDiagnostics.set(
    roomId,
    [...(memoryDiagnostics.get(roomId) ?? []), event].slice(-500),
  );
}

export async function getDiagnostics(
  roomId: string,
): Promise<DiagnosticEvent[]> {
  if (redis) {
    const rows = await redis.lrange<string>(diagnosticKey(roomId), 0, -1);
    return rows.map((row) =>
      typeof row === "string"
        ? (JSON.parse(row) as DiagnosticEvent)
        : (row as DiagnosticEvent),
    );
  }
  return structuredClone(memoryDiagnostics.get(roomId) ?? []);
}

export async function pushSignal(
  roomId: string,
  targetId: string,
  signal: QueuedSignal,
): Promise<void> {
  const key = signalKey(roomId, targetId);
  if (redis) {
    await redis.rpush(key, JSON.stringify(signal));
    await redis.expire(key, ROOM_TTL_SECONDS);
    return;
  }
  memorySignals.set(key, [...(memorySignals.get(key) ?? []), signal]);
}

export async function drainSignals(
  roomId: string,
  peerId: string,
): Promise<QueuedSignal[]> {
  const key = signalKey(roomId, peerId);
  if (redis) {
    const script =
      "local v=redis.call('LRANGE',KEYS[1],0,-1); redis.call('DEL',KEYS[1]); return v";
    const rows = (await redis.eval(script, [key], [])) as string[] | null;
    return (rows ?? []).map((row) =>
      typeof row === "string"
        ? (JSON.parse(row) as QueuedSignal)
        : (row as QueuedSignal),
    );
  }
  const signals = memorySignals.get(key) ?? [];
  memorySignals.delete(key);
  return structuredClone(signals);
}

export async function rateLimit(key: string, limit: number): Promise<boolean> {
  if (!redis) return true;
  const redisKey = `kalost:rate:${key}`;
  const count = await redis.incr(redisKey);
  if (count === 1) await redis.expire(redisKey, 60);
  return count <= limit;
}

export const publicRoom = (room: SignalRoom) => ({
  id: room.id,
  maxPlayers: room.maxPlayers,
  expiresAt: room.expiresAt,
  peers: room.peers.map(({ id, name, role, joinedAt }) => ({
    id,
    name,
    role,
    joinedAt,
  })),
});

export const peerAuthorized = (
  room: SignalRoom,
  peerId: string,
  token: string,
) => room.peers.some((peer) => peer.id === peerId && peer.token === token);
