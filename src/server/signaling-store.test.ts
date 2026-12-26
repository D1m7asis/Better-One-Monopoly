import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SignalRoom } from "./signaling-store";

beforeEach(() => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  vi.stubEnv("UPSTASH_KV_REST_API_URL", "");
  vi.stubEnv("UPSTASH_KV_REST_API_TOKEN", "");
  vi.stubEnv("KV_REST_API_URL", "");
  vi.stubEnv("KV_REST_API_TOKEN", "");
});

afterEach(() => {
  vi.doUnmock("@upstash/redis");
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("uses the prefixed Vercel store ahead of a stale KV connection", async () => {
  vi.stubEnv("UPSTASH_KV_REST_API_URL", "https://rooms.example.org");
  vi.stubEnv("UPSTASH_KV_REST_API_TOKEN", "rooms-token");
  vi.stubEnv("KV_REST_API_URL", "https://old.example.org");
  vi.stubEnv("KV_REST_API_TOKEN", "old-token");
  const Redis = vi.fn(function () {
    return { get: async () => null };
  });
  vi.doMock("@upstash/redis", () => ({ Redis }));

  const store = await import("./signaling-store");
  expect(await store.getRoom("DEADBEEF")).toBeNull();
  expect(Redis).toHaveBeenCalledWith({
    url: "https://rooms.example.org",
    token: "rooms-token",
  });
});

describe("signaling session cleanup", () => {
  it("expires abandoned rooms and their queued signals after one hour", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-12T12:00:00Z"));
    const store = await import("./signaling-store");
    const room: SignalRoom = {
      id: "DEADBEEF",
      inviteToken: "invite-token-for-expiration-test",
      maxPlayers: 2,
      peers: [
        {
          id: "host",
          name: "Кекыч",
          token: "host-token-for-expiration-test",
          role: "host",
          joinedAt: Date.now(),
        },
      ],
      createdAt: Date.now(),
      expiresAt: 0,
    };

    await store.saveRoom(room);
    await store.pushSignal(room.id, "host", {
      senderId: "guest",
      payload: { type: "ready" },
      createdAt: Date.now(),
    });
    await store.pushDiagnostic(room.id, {
      peerId: "host",
      peerName: "Кекыч",
      role: "host",
      category: "transport",
      event: "test",
      clientAt: Date.now(),
      serverAt: Date.now(),
    });
    expect(store.ROOM_TTL_SECONDS).toBe(3600);

    vi.advanceTimersByTime(60 * 60 * 1000 + 1);

    expect(await store.getRoom(room.id)).toBeNull();
    expect(await store.drainSignals(room.id, "host")).toEqual([]);
    expect(await store.getDiagnostics(room.id)).toEqual([]);
  });

  it("refreshes an active room without writing on every poll", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-12T12:00:00Z"));
    const store = await import("./signaling-store");
    const room: SignalRoom = {
      id: "CAFEBABE",
      inviteToken: "invite-token-for-touch-test",
      maxPlayers: 2,
      peers: [],
      createdAt: Date.now(),
      expiresAt: 0,
    };

    await store.saveRoom(room);
    const initialExpiry = room.expiresAt;
    vi.advanceTimersByTime(5 * 60 * 1000);
    await store.touchRoom(room);
    expect(room.expiresAt).toBe(initialExpiry);

    vi.advanceTimersByTime(6 * 60 * 1000);
    await store.touchRoom(room);
    expect(room.expiresAt).toBe(Date.now() + 60 * 60 * 1000);
  });
});
