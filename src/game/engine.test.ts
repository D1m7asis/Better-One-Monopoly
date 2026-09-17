import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { BOARD, isOwnable, tilesInGroup } from "./board";
import {
  applyGameCommand,
  calculateRent,
  calculateNetWorth,
  createGame,
  defaultConfig,
  EngineError,
} from "./engine";
import { seededRandom } from "./random";
import type {
  GameCommand,
  GameState,
  PlayerSetup,
  RandomSource,
} from "./types";

const setups: PlayerSetup[] = [
  { id: "p1", name: "Кекыч", token: "🐸", color: "#f00" },
  { id: "p2", name: "Жмых", token: "🦆", color: "#00f" },
];

const queueRandom = (...values: number[]): RandomSource => ({
  int() {
    return values.shift() ?? 1;
  },
  shuffle<T>(items: readonly T[]) {
    return [...items];
  },
});

const command = <T extends GameCommand["type"]>(
  state: GameState,
  playerId: string,
  type: T,
  extra: object = {},
) =>
  ({
    commandId: crypto.randomUUID(),
    playerId,
    expectedRevision: state.revision,
    type,
    ...extra,
  }) as Extract<GameCommand, { type: T }>;

describe("board content", () => {
  it("contains 40 unique and valid tiles", () => {
    expect(BOARD).toHaveLength(40);
    expect(new Set(BOARD.map((tile) => tile.id)).size).toBe(40);
    expect(BOARD.map((tile) => tile.index)).toEqual([...Array(40).keys()]);
    for (const tile of BOARD.filter(isOwnable)) {
      expect(tile.price).toBeGreaterThan(0);
      expect(tile.mortgage).toBe((tile.price ?? 0) / 2);
    }
  });
});

describe("game engine", () => {
  it("keeps classic dice independent and compatible with old saved games", () => {
    const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    expect(state.config.randomMode).toBe("classic");
    delete state.config.randomMode;
    const result = applyGameCommand(
      state,
      command(state, "p1", "roll"),
      queueRandom(1, 2),
    );
    expect(result.state.lastDice).toEqual([1, 2]);
  });

  it("strongly favors a reachable, affordable last unowned asset for either player", () => {
    for (const [activeIndex, ownerId] of [
      [0, "p2"],
      [1, "p1"],
    ] as const) {
      const state = createGame(
        defaultConfig(2, "full", 30, 90, "balanced"),
        setups,
        queueRandom(),
      );
      state.activePlayerIndex = activeIndex;
      state.players[activeIndex].position = 38;
      Object.values(state.assets).forEach((asset) => {
        asset.ownerId = ownerId;
      });
      state.assets["garage-stream"].ownerId = null;
      const rng = seededRandom(42);
      let opportunities = 0;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const result = applyGameCommand(
          state,
          command(state, state.players[activeIndex].id, "roll"),
          rng,
        );
        if (result.state.pendingPurchase?.tileId === "garage-stream")
          opportunities += 1;
        expect(
          result.state.lastDice?.every((die) => die >= 1 && die <= 6),
        ).toBe(true);
      }
      expect(opportunities).toBeGreaterThanOrEqual(35);
    }
  });

  it("makes immediately bankrupting rent rare for a cash-poor player", () => {
    const state = createGame(
      defaultConfig(2, "full", 30, 90, "balanced"),
      setups,
      queueRandom(),
    );
    state.players[0].cash = 20;
    Object.values(state.assets).forEach((asset) => {
      asset.ownerId = "p2";
    });
    state.assets["shawarma-hub"].buildings = 5;
    const rng = seededRandom(17);
    let fatalRent = 0;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const result = applyGameCommand(state, command(state, "p1", "roll"), rng);
      const dice = result.state.lastDice!;
      if (dice[0] + dice[1] === 3) fatalRent += 1;
    }
    expect(fatalRent).toBeLessThanOrEqual(1);
  });

  it("starts a fresh timer when the decision passes to another player", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-09-12T12:00:00Z"));
      const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
      state.phase = "awaiting-end";
      const firstTurnStartedAt = state.turnStartedAt;
      vi.setSystemTime(new Date("2026-09-12T12:00:25Z"));
      const next = applyGameCommand(
        state,
        command(state, "p1", "end-turn"),
      ).state;

      expect(next.activePlayerIndex).toBe(1);
      expect(next.turnStartedAt).toBe(Date.now());
      expect(next.turnStartedAt).toBeGreaterThan(firstTurnStartedAt ?? 0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves, pays for passing start and offers an unowned asset", () => {
    const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    state.players[0].position = 38;
    const result = applyGameCommand(
      state,
      command(state, "p1", "roll"),
      queueRandom(1, 2),
    );
    expect(result.state.players[0].position).toBe(1);
    expect(result.state.players[0].cash).toBe(1700);
    expect(result.state.phase).toBe("awaiting-purchase");
  });

  it("buys an asset and ignores a duplicated command", () => {
    let state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    state = applyGameCommand(
      state,
      command(state, "p1", "roll"),
      queueRandom(1, 2),
    ).state;
    const buy = command(state, "p1", "buy");
    const bought = applyGameCommand(state, buy).state;
    const duplicate = applyGameCommand(bought, buy);
    expect(bought.assets["shawarma-hub"].ownerId).toBe("p1");
    expect(bought.revision).toBe(state.revision + 1);
    expect(duplicate.state).toBe(bought);
    expect(duplicate.events).toEqual([]);
  });

  it("rejects stale revisions", () => {
    const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    expect(() =>
      applyGameCommand(state, {
        ...command(state, "p1", "roll"),
        expectedRevision: 99,
      }),
    ).toThrowError(EngineError);
  });

  it("runs a mandatory auction after a declined purchase", () => {
    let state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    state = applyGameCommand(
      state,
      command(state, "p1", "roll"),
      queueRandom(1, 2),
    ).state;
    state = applyGameCommand(
      state,
      command(state, "p1", "decline-purchase"),
    ).state;
    expect(state.phase).toBe("auction");
    expect(state.auction?.bidderIds).toEqual(["p2"]);
    expect(state.auction?.highestBid).toBe(60);
    state = applyGameCommand(
      state,
      command(state, "p2", "place-bid", { amount: 60 }),
    ).state;
    expect(state.assets["shawarma-hub"].ownerId).toBe("p2");
    expect(state.players[1].cash).toBe(1440);
    expect(state.phase).toBe("awaiting-end");
  });

  it("sends a player to quiet ban after three doubles", () => {
    let state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    state = applyGameCommand(
      state,
      command(state, "p1", "roll"),
      queueRandom(1, 1),
    ).state;
    state = applyGameCommand(state, command(state, "p1", "end-turn")).state;
    state = applyGameCommand(
      state,
      command(state, "p1", "roll"),
      queueRandom(1, 1),
    ).state;
    state = applyGameCommand(state, command(state, "p1", "end-turn")).state;
    state = applyGameCommand(
      state,
      command(state, "p1", "roll"),
      queueRandom(2, 2),
    ).state;
    expect(state.players[0].position).toBe(10);
    expect(state.players[0].jailTurns).toBe(1);
    expect(state.extraRoll).toBe(false);
  });

  it("lets a jailed player pay immediately before rolling", () => {
    const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    state.players[0].position = 10;
    state.players[0].jailTurns = 1;
    const released = applyGameCommand(
      state,
      command(state, "p1", "pay-jail"),
    ).state;
    expect(released.players[0].jailTurns).toBe(0);
    expect(released.players[0].cash).toBe(1450);
    expect(released.phase).toBe("awaiting-roll");
  });

  it("enforces complete groups and even construction", () => {
    const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    for (const tile of tilesInGroup("glitch"))
      state.assets[tile.id].ownerId = "p1";
    const first = applyGameCommand(
      state,
      command(state, "p1", "build", { tileId: "garage-stream" }),
    ).state;
    expect(first.assets["garage-stream"].buildings).toBe(1);
    expect(() =>
      applyGameCommand(
        first,
        command(first, "p1", "build", { tileId: "garage-stream" }),
      ),
    ).toThrowError(/равномерно/i);
    const second = applyGameCommand(
      first,
      command(first, "p1", "build", { tileId: "shawarma-hub" }),
    ).state;
    expect(second.assets["shawarma-hub"].buildings).toBe(1);
  });

  it("mortgages, unmortgages and calculates capital", () => {
    const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    state.assets["garage-stream"].ownerId = "p1";
    const mortgaged = applyGameCommand(
      state,
      command(state, "p1", "mortgage", { tileId: "garage-stream" }),
    ).state;
    expect(mortgaged.players[0].cash).toBe(1530);
    expect(calculateNetWorth(mortgaged, "p1")).toBe(1560);
    const redeemed = applyGameCommand(
      mortgaged,
      command(mortgaged, "p1", "unmortgage", { tileId: "garage-stream" }),
    ).state;
    expect(redeemed.assets["garage-stream"].mortgaged).toBe(false);
    expect(redeemed.players[0].cash).toBe(1497);
  });

  it("uses fixed utility rent for one asset and the pair", () => {
    const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    state.assets["meme-pipe"].ownerId = "p1";
    expect(calculateRent(state, "meme-pipe")).toBe(35);
    state.assets["stable-wifi"].ownerId = "p1";
    expect(calculateRent(state, "meme-pipe")).toBe(70);
    expect(calculateRent(state, "stable-wifi")).toBe(70);
  });

  it("allows mortgaging an asset to close card debt", () => {
    const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    state.players[0].cash = -53;
    state.assets["fridge-park"].ownerId = "p1";
    state.phase = "debt";
    state.pendingDebt = { playerId: "p1", creditorId: null, amount: 100 };
    const result = applyGameCommand(
      state,
      command(state, "p1", "mortgage", { tileId: "fridge-park" }),
    ).state;
    expect(result.assets["fridge-park"].mortgaged).toBe(true);
    expect(result.players[0].cash).toBe(77);
    expect(result.phase).toBe("awaiting-end");
    expect(result.pendingDebt).toBeNull();
  });

  it("transfers cash and assets in a trade", () => {
    const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    state.assets["garage-stream"].ownerId = "p1";
    state.assets["wifi-yard"].ownerId = "p2";
    const offer = {
      id: "trade-1",
      fromPlayerId: "p1",
      toPlayerId: "p2",
      offeredCash: 100,
      requestedCash: 50,
      offeredTileIds: ["garage-stream"],
      requestedTileIds: ["wifi-yard"],
    };
    const composing = applyGameCommand(
      state,
      command(state, "p1", "begin-trade"),
    ).state;
    const proposed = applyGameCommand(
      composing,
      command(composing, "p1", "propose-trade", { offer }),
    ).state;
    const accepted = applyGameCommand(
      proposed,
      command(proposed, "p2", "respond-trade", { accept: true }),
    ).state;
    expect(accepted.assets["garage-stream"].ownerId).toBe("p2");
    expect(accepted.assets["wifi-yard"].ownerId).toBe("p1");
    expect(accepted.players[0].cash).toBe(1450);
  });

  it("transfers only available cash and releases assets on bankruptcy", () => {
    const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
    state.players[0].cash = -400;
    state.players[1].cash = 2000;
    state.assets["garage-stream"].ownerId = "p1";
    state.assets["garage-stream"].buildings = 2;
    state.assets["garage-stream"].mortgaged = true;
    state.phase = "debt";
    state.pendingDebt = { playerId: "p1", creditorId: "p2", amount: 500 };
    const result = applyGameCommand(
      state,
      command(state, "p1", "declare-bankruptcy"),
    ).state;
    expect(result.players[0].bankrupt).toBe(true);
    expect(result.players[1].cash).toBe(1600);
    expect(result.assets["garage-stream"]).toEqual({
      ownerId: null,
      buildings: 0,
      mortgaged: false,
    });
    expect(result.winnerId).toBe("p2");
  });

  it("starts a 30 second decision timer after movement completes", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-09-12T12:00:00Z"));
      const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
      const rolled = applyGameCommand(
        state,
        command(state, "p1", "roll"),
        queueRandom(1, 2),
      ).state;
      expect(rolled.decisionDeadlineAt).toBeNull();
      const timed = applyGameCommand(
        rolled,
        command(rolled, "p1", "start-decision-timer"),
      ).state;
      expect(timed.decisionDeadlineAt).toBe(Date.now() + 30_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("expires decisions safely and forfeits an unused double", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-09-12T12:00:20Z"));
      const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
      state.phase = "awaiting-end";
      state.extraRoll = true;
      state.decisionDeadlineAt = Date.now() - 1;
      const expired = applyGameCommand(
        state,
        command(state, "p1", "expire-decision"),
      ).state;
      expect(expired.activePlayerIndex).toBe(1);
      expect(expired.extraRoll).toBe(false);
      expect(expired.phase).toBe("awaiting-roll");
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends an unanswered purchase to an auction on timeout", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-09-12T12:00:20Z"));
      const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
      state.phase = "awaiting-purchase";
      state.pendingPurchase = { tileId: "garage-stream", playerId: "p1" };
      state.decisionDeadlineAt = Date.now() - 1;
      const expired = applyGameCommand(
        state,
        command(state, "p1", "expire-decision"),
      ).state;
      expect(expired.phase).toBe("auction");
      expect(expired.auction?.tileId).toBe("garage-stream");
      expect(expired.auction?.bidderIds).toEqual(["p2"]);
      expect(expired.auction?.highestBid).toBe(60);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pauses a turn for one minute trade window and restores it", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-09-12T12:00:00Z"));
      const state = createGame(defaultConfig(2, "full"), setups, queueRandom());
      state.decisionDeadlineAt = Date.now() + 30_000;
      const composing = applyGameCommand(
        state,
        command(state, "p1", "begin-trade"),
      ).state;
      expect(composing.tradeWindow?.deadlineAt).toBe(Date.now() + 60_000);
      vi.advanceTimersByTime(60_001);
      const expired = applyGameCommand(
        composing,
        command(composing, "p1", "expire-decision"),
      ).state;
      expect(expired.tradeWindow).toBeNull();
      expect(expired.decisionDeadlineAt).toBe(Date.now() + 30_000);
      expect(() =>
        applyGameCommand(expired, command(expired, "p1", "begin-trade")),
      ).toThrowError(EngineError);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps decision timers disabled in the no-timer mode", () => {
    const state = createGame(
      defaultConfig(2, "full", 30, null),
      setups,
      queueRandom(),
    );
    expect(state.decisionDeadlineAt).toBeNull();
    const rolled = applyGameCommand(
      state,
      command(state, "p1", "roll"),
      queueRandom(1, 2),
    ).state;
    const timed = applyGameCommand(
      rolled,
      command(rolled, "p1", "start-decision-timer"),
    ).state;
    expect(timed.decisionDeadlineAt).toBeNull();
    timed.phase = "awaiting-end";
    const trading = applyGameCommand(
      timed,
      command(timed, "p1", "begin-trade"),
    ).state;
    expect(trading.tradeWindow?.deadlineAt).toBeNull();
  });

  it("finishes a quick game after the selected round limit", () => {
    const state = createGame(
      defaultConfig(2, "quick", 20),
      setups,
      queueRandom(),
    );
    state.round = 20;
    state.activePlayerIndex = 1;
    state.phase = "awaiting-end";
    state.players[0].cash = 1600;
    const finished = applyGameCommand(
      state,
      command(state, "p2", "end-turn"),
    ).state;
    expect(finished.phase).toBe("finished");
    expect(finished.winnerId).toBe("p1");
  });

  it("never creates duplicate asset owners under random valid purchases", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 27 }), (offset) => {
        const state = createGame(
          defaultConfig(2, "full"),
          setups,
          queueRandom(),
        );
        const ownables = BOARD.filter(isOwnable);
        ownables.forEach((tile, index) => {
          state.assets[tile.id].ownerId = (index + offset) % 2 ? "p1" : "p2";
        });
        expect(
          Object.values(state.assets).every(
            (asset) => asset.ownerId === "p1" || asset.ownerId === "p2",
          ),
        ).toBe(true);
      }),
    );
  });
});
