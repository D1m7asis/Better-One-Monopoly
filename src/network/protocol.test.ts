import { describe, expect, it } from "vitest";
import { createGame, defaultConfig } from "@/game/engine";
import { parseChannelMessage, signalPayloadSchema } from "./protocol";

describe("network protocol", () => {
  it("accepts a WebRTC offer and rejects unknown signals", () => {
    expect(signalPayloadSchema.parse({ type: "offer", sdp: "v=0" })).toEqual({
      type: "offer",
      sdp: "v=0",
    });
    expect(() =>
      signalPayloadSchema.parse({ type: "teleport", sdp: "v=0" }),
    ).toThrow();
  });

  it("rejects malformed channel messages", () => {
    expect(() => parseChannelMessage("null")).toThrow();
    expect(() => parseChannelMessage("not-json")).toThrow();
    expect(() =>
      parseChannelMessage(JSON.stringify({ type: "teleport" })),
    ).toThrow();
    expect(() =>
      parseChannelMessage(
        JSON.stringify({
          type: "command",
          command: {
            type: "roll",
            commandId: "x",
            playerId: "p1",
            expectedRevision: -1,
          },
        }),
      ),
    ).toThrow();
  });

  it("accepts a canonical snapshot and rejects a damaged one", () => {
    const state = createGame(defaultConfig(2, "full"), [
      { id: "p1", name: "Кекыч", token: "🐸", color: "#f00" },
      { id: "p2", name: "Жмых", token: "🦆", color: "#00f" },
    ]);
    expect(
      parseChannelMessage(JSON.stringify({ type: "state", state, events: [] }))
        .type,
    ).toBe("state");
    const untimed = createGame(defaultConfig(2, "full", 30, null), [
      { id: "p1", name: "Кекыч", token: "🐸", color: "#f00" },
      { id: "p2", name: "Жмых", token: "🦆", color: "#00f" },
    ]);
    expect(
      parseChannelMessage(
        JSON.stringify({ type: "state", state: untimed, events: [] }),
      ).type,
    ).toBe("state");
    expect(() =>
      parseChannelMessage(
        JSON.stringify({
          type: "state",
          state: {
            ...state,
            players: [{ ...state.players[0], position: 999 }],
          },
          events: [],
        }),
      ),
    ).toThrow();
  });

  it("preserves bot seats in a host snapshot", () => {
    const state = createGame(defaultConfig(2, "full"), [
      { id: "host", name: "Хост", token: "🐸", color: "#f00" },
      {
        id: "bot-1",
        name: "Бот Борис",
        token: "🤖",
        color: "#00f",
        isBot: true,
      },
    ]);
    const message = parseChannelMessage(
      JSON.stringify({ type: "state", state, events: [] }),
    );
    expect(message.type).toBe("state");
    if (message.type === "state")
      expect(message.state.players[1].isBot).toBe(true);
  });

  it("accepts the balanced dice setting and rejects unknown modes", () => {
    const state = createGame(defaultConfig(2, "full", 30, 90, "balanced"), [
      { id: "p1", name: "Кекыч", token: "🐸", color: "#f00" },
      { id: "p2", name: "Жмых", token: "🦆", color: "#00f" },
    ]);
    const payload = { type: "state", state, events: [] };
    expect(parseChannelMessage(JSON.stringify(payload)).type).toBe("state");
    expect(() =>
      parseChannelMessage(
        JSON.stringify({
          ...payload,
          state: {
            ...state,
            config: { ...state.config, randomMode: "rigged" },
          },
        }),
      ),
    ).toThrow();
  });
});
