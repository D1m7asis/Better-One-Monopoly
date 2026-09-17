import { describe, expect, it } from "vitest";
import { botActorId, chooseBotAction } from "./bot";
import { applyGameCommand, createGame, defaultConfig } from "./engine";
import type {
  GameCommand,
  GameState,
  PlayerSetup,
  RandomSource,
} from "./types";

const players: PlayerSetup[] = [
  { id: "human", name: "Человек", token: "🐸", color: "#f00" },
  { id: "bot", name: "Бот", token: "🤖", color: "#00f", isBot: true },
];

const random = (...rolls: number[]): RandomSource => ({
  int() {
    return rolls.shift() ?? 1;
  },
  shuffle<T>(items: readonly T[]) {
    return [...items];
  },
});

const game = () => createGame(defaultConfig(2, "full"), players, random());

const act = (
  state: GameState,
  playerId: string,
  action: NonNullable<ReturnType<typeof chooseBotAction>>,
  rng = random(),
) =>
  applyGameCommand(
    state,
    {
      ...action,
      commandId: crypto.randomUUID(),
      expectedRevision: state.revision,
      playerId,
    } as GameCommand,
    rng,
  ).state;

describe("bot decisions", () => {
  it("plays a turn through the engine, buys a street and returns control", () => {
    let state = game();
    expect(chooseBotAction(state)).toBeNull();
    state.phase = "awaiting-end";
    state = act(state, "human", { type: "end-turn" });
    expect(botActorId(state)).toBe("bot");
    expect(chooseBotAction(state)).toEqual({ type: "roll" });
    state = act(state, "bot", { type: "roll" }, random(1, 2));
    expect(state.pendingPurchase?.tileId).toBe("shawarma-hub");
    expect(chooseBotAction(state)).toEqual({ type: "buy" });
    state = act(state, "bot", { type: "buy" });
    expect(state.assets["shawarma-hub"].ownerId).toBe("bot");
    expect(chooseBotAction(state)).toEqual({ type: "end-turn" });
    state = act(state, "bot", { type: "end-turn" });
    expect(state.players[state.activePlayerIndex].id).toBe("human");
    expect(chooseBotAction(state)).toBeNull();
  });

  it("bids at the real card price and passes when unaffordable", () => {
    const state = game();
    state.phase = "auction";
    state.auction = {
      tileId: "shawarma-hub",
      bidderIds: ["bot"],
      currentBidderIndex: 0,
      highestBid: 60,
      highestBidderId: null,
      passedIds: [],
    };
    expect(chooseBotAction(state)).toEqual({ type: "place-bid", amount: 60 });
    state.players[1].cash = 100;
    expect(chooseBotAction(state)).toEqual({ type: "pass-auction" });
  });

  it("sells buildings, then mortgages assets to pay a debt", () => {
    const state = game();
    state.phase = "debt";
    state.pendingDebt = { playerId: "bot", creditorId: null, amount: 300 };
    state.players[1].cash = -30;
    state.assets["garage-stream"].ownerId = "bot";
    state.assets["shawarma-hub"].ownerId = "bot";
    state.assets["garage-stream"].buildings = 1;
    expect(chooseBotAction(state)).toEqual({
      type: "sell-building",
      tileId: "garage-stream",
    });
    state.assets["garage-stream"].buildings = 0;
    expect(chooseBotAction(state)?.type).toBe("mortgage");
    state.assets["garage-stream"].mortgaged = true;
    state.assets["shawarma-hub"].mortgaged = true;
    expect(chooseBotAction(state)).toEqual({ type: "declare-bankruptcy" });
  });

  it("answers a trade only when it does not lose value", () => {
    const state = game();
    state.assets["garage-stream"].ownerId = "bot";
    state.tradeWindow = {
      initiatorId: "human",
      stage: "awaiting-response",
      deadlineAt: Date.now() + 60_000,
      resumeRemainingMs: 10_000,
    };
    state.pendingTrade = {
      id: "trade",
      fromPlayerId: "human",
      toPlayerId: "bot",
      offeredCash: 80,
      requestedCash: 0,
      offeredTileIds: [],
      requestedTileIds: ["garage-stream"],
    };
    expect(chooseBotAction(state)).toEqual({
      type: "respond-trade",
      accept: true,
    });
    state.pendingTrade.offeredCash = 10;
    expect(chooseBotAction(state)).toEqual({
      type: "respond-trade",
      accept: false,
    });
  });

  it("pays to leave jail and builds evenly while keeping a cash reserve", () => {
    const state = game();
    state.activePlayerIndex = 1;
    state.players[1].jailTurns = 1;
    expect(chooseBotAction(state)).toEqual({ type: "pay-jail" });
    state.players[1].jailTurns = 0;
    state.phase = "awaiting-end";
    state.assets["garage-stream"].ownerId = "bot";
    state.assets["shawarma-hub"].ownerId = "bot";
    expect(chooseBotAction(state)).toEqual({
      type: "build",
      tileId: "shawarma-hub",
    });
    state.players[1].cash = 220;
    expect(chooseBotAction(state)).toEqual({ type: "end-turn" });
  });
});
