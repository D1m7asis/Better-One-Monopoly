import {
  BOARD,
  CHANCE_CARDS,
  COMMUNITY_CARDS,
  isOwnable,
  tilesInGroup,
} from "./board";
import { CARDS, type CardEffect } from "./cards";
import { cryptoRandom } from "./random";
import {
  GAME_SCHEMA_VERSION,
  type AssetState,
  type EngineResult,
  type GameCommand,
  type GameConfig,
  type GameEvent,
  type GameState,
  type Player,
  type PlayerCount,
  type PlayerSetup,
  type RandomSource,
  type TradeOffer,
} from "./types";

export class EngineError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "EngineError";
  }
}

function fail(code: string, message: string): never {
  throw new EngineError(code, message);
}

const POST_ACTION_SECONDS = 30;
const TRADE_SECONDS = 60;

const playerById = (state: GameState, id: string): Player => {
  const player = state.players.find((candidate) => candidate.id === id);
  if (!player) fail("PLAYER_NOT_FOUND", "Игрок не найден.");
  return player;
};

const activePlayer = (state: GameState): Player =>
  state.players[state.activePlayerIndex];

const addLog = (
  state: GameState,
  text: string,
  tone: GameState["log"][number]["tone"] = "neutral",
) => {
  state.log.push({
    id: crypto.randomUUID(),
    revision: state.revision,
    tone,
    text,
  });
  state.log = state.log.slice(-80);
};

const startDecisionTimer = (state: GameState, seconds: number) => {
  state.turnStartedAt = state.updatedAt;
  state.decisionDeadlineAt =
    state.config.turnDurationSeconds === null
      ? null
      : state.updatedAt + seconds * 1000;
};

const assetState = (state: GameState, tileId: string): AssetState => {
  const asset = state.assets[tileId];
  if (!asset) fail("NOT_AN_ASSET", "Этой клеткой нельзя владеть.");
  return asset;
};

const ownsFullGroup = (
  state: GameState,
  playerId: string,
  tileId: string,
): boolean => {
  const tile = BOARD.find((candidate) => candidate.id === tileId);
  if (!tile?.group) return false;
  return tilesInGroup(tile.group).every(
    (member) => state.assets[member.id]?.ownerId === playerId,
  );
};

export const calculateRent = (state: GameState, tileId: string): number => {
  const tile = BOARD.find((candidate) => candidate.id === tileId);
  if (!tile || !isOwnable(tile)) return 0;
  const asset = state.assets[tileId];
  if (!asset?.ownerId || asset.mortgaged) return 0;
  if (tile.kind === "property") {
    const rents = tile.rents ?? [];
    const base = rents[Math.min(asset.buildings, rents.length - 1)] ?? 0;
    return asset.buildings === 0 && ownsFullGroup(state, asset.ownerId, tileId)
      ? base * 2
      : base;
  }
  if (tile.kind === "transit") {
    const count = BOARD.filter(
      (candidate) =>
        candidate.kind === "transit" &&
        state.assets[candidate.id]?.ownerId === asset.ownerId,
    ).length;
    return tile.rents?.[count - 1] ?? 25;
  }
  const count = BOARD.filter(
    (candidate) =>
      candidate.kind === "utility" &&
      state.assets[candidate.id]?.ownerId === asset.ownerId,
  ).length;
  return tile.rents?.[count - 1] ?? 35;
};

const changeCash = (
  state: GameState,
  player: Player,
  amount: number,
  events: GameEvent[],
) => {
  player.cash += amount;
  events.push({ type: "cash-changed", playerId: player.id, amount });
};

const sendToJail = (state: GameState, player: Player, events: GameEvent[]) => {
  const from = player.position;
  player.position = 10;
  player.jailTurns = 1;
  player.doublesInRow = 0;
  state.extraRoll = false;
  events.push({ type: "player-moved", playerId: player.id, from, to: 10 });
  addLog(state, `${player.name} улетает в тихий бан.`, "bad");
};

const moveTo = (
  state: GameState,
  player: Player,
  position: number,
  events: GameEvent[],
  collectStart = true,
) => {
  const from = player.position;
  const destination = (position + BOARD.length) % BOARD.length;
  if (
    collectStart &&
    (position >= BOARD.length || destination <= from) &&
    destination !== 10
  ) {
    changeCash(state, player, state.config.passStartReward, events);
    addLog(
      state,
      `${player.name} прошёл круг и получил ${state.config.passStartReward}К.`,
      "good",
    );
  }
  player.position = destination;
  events.push({
    type: "player-moved",
    playerId: player.id,
    from,
    to: player.position,
  });
};

const nearestTile = (from: number, kind: "transit" | "utility") => {
  for (let step = 1; step <= BOARD.length; step += 1) {
    const index = (from + step) % BOARD.length;
    if (BOARD[index].kind === kind) return index;
  }
  return from;
};

const enterDebtIfNeeded = (
  state: GameState,
  player: Player,
  creditorId: string | null,
  amount: number,
) => {
  if (player.cash >= 0) return false;
  state.phase = "debt";
  state.pendingDebt = { playerId: player.id, creditorId, amount };
  addLog(state, `${player.name} ушёл в минус и должен найти деньги.`, "bad");
  return true;
};

const applyCardEffect = (
  state: GameState,
  player: Player,
  effect: CardEffect,
  diceTotal: number,
  rng: RandomSource,
  events: GameEvent[],
) => {
  switch (effect.kind) {
    case "cash":
      changeCash(state, player, effect.amount, events);
      enterDebtIfNeeded(state, player, null, Math.abs(effect.amount));
      break;
    case "move-to":
      moveTo(state, player, effect.position, events);
      resolveLanding(state, player, diceTotal, rng, events);
      break;
    case "move-by":
      moveTo(state, player, player.position + effect.amount, events, false);
      resolveLanding(state, player, diceTotal, rng, events);
      break;
    case "go-to-jail":
      sendToJail(state, player, events);
      break;
    case "jail-free":
      player.jailFreeCards += 1;
      break;
    case "pay-all":
      for (const other of state.players.filter(
        (candidate) => !candidate.bankrupt && candidate.id !== player.id,
      )) {
        changeCash(state, player, -effect.amount, events);
        changeCash(state, other, effect.amount, events);
      }
      enterDebtIfNeeded(state, player, null, effect.amount);
      break;
    case "collect-all":
      for (const other of state.players.filter(
        (candidate) => !candidate.bankrupt && candidate.id !== player.id,
      )) {
        const paid = Math.min(effect.amount, Math.max(0, other.cash));
        changeCash(state, other, -paid, events);
        changeCash(state, player, paid, events);
      }
      break;
    case "repairs": {
      const cost = Object.entries(state.assets)
        .filter(([, asset]) => asset.ownerId === player.id)
        .reduce(
          (sum, [, asset]) =>
            sum +
            (asset.buildings === 5
              ? effect.perHeadquarters
              : asset.buildings * effect.perBuilding),
          0,
        );
      changeCash(state, player, -cost, events);
      enterDebtIfNeeded(state, player, null, cost);
      break;
    }
    case "nearest": {
      const target = nearestTile(player.position, effect.tileKind);
      moveTo(state, player, target, events);
      resolveLanding(state, player, diceTotal, rng, events);
      break;
    }
  }
};

const drawCard = (
  state: GameState,
  player: Player,
  deck: "chance" | "community",
  diceTotal: number,
  rng: RandomSource,
  events: GameEvent[],
) => {
  const cards = deck === "chance" ? state.chanceDeck : state.communityDeck;
  const cursorKey = deck === "chance" ? "chanceCursor" : "communityCursor";
  const cardId = cards[state[cursorKey] % cards.length];
  state[cursorKey] = (state[cursorKey] + 1) % cards.length;
  const card = CARDS[cardId];
  events.push({ type: "card-drawn", playerId: player.id, cardId });
  addLog(state, `${player.name}: «${card.title}». ${card.text}`, "special");
  applyCardEffect(state, player, card.effect, diceTotal, rng, events);
};

function resolveLanding(
  state: GameState,
  player: Player,
  diceTotal: number,
  rng: RandomSource,
  events: GameEvent[],
) {
  const tile = BOARD[player.position];
  if (isOwnable(tile)) {
    const asset = state.assets[tile.id];
    if (!asset.ownerId) {
      state.pendingPurchase = { tileId: tile.id, playerId: player.id };
      state.phase = "awaiting-purchase";
      addLog(
        state,
        `${player.name} попал на «${tile.name}». Можно купить за ${tile.price}К.`,
        "special",
      );
      return;
    }
    if (asset.ownerId !== player.id && !asset.mortgaged) {
      const owner = playerById(state, asset.ownerId);
      const rent = calculateRent(state, tile.id);
      changeCash(state, player, -rent, events);
      changeCash(state, owner, rent, events);
      addLog(
        state,
        `${player.name} платит ${rent}К игроку ${owner.name} за «${tile.name}».`,
        "bad",
      );
      if (enterDebtIfNeeded(state, player, owner.id, rent)) return;
    }
  } else if (tile.kind === "tax") {
    const amount = tile.amount ?? 0;
    changeCash(state, player, -amount, events);
    addLog(
      state,
      `${player.name} оплачивает «${tile.name}»: ${amount}К.`,
      "bad",
    );
    if (enterDebtIfNeeded(state, player, null, amount)) return;
  } else if (tile.kind === "chance") {
    drawCard(state, player, "chance", diceTotal, rng, events);
    if (state.phase !== "awaiting-roll") return;
  } else if (tile.kind === "community") {
    drawCard(state, player, "community", diceTotal, rng, events);
    if (state.phase !== "awaiting-roll") return;
  } else if (tile.kind === "go-to-jail") {
    sendToJail(state, player, events);
  } else if (tile.kind === "parking") {
    addLog(
      state,
      `${player.name} ничего не делает в чилл-зоне. Идеальный ход.`,
    );
  }
  if (state.phase !== "debt" && state.phase !== "awaiting-purchase")
    state.phase = "awaiting-end";
}

export const defaultConfig = (
  playerCount: PlayerCount,
  mode: "full" | "quick",
  roundLimit: 20 | 30 | 40 = 30,
  turnDurationSeconds: 60 | 90 | 120 | null = 90,
  randomMode: "classic" | "balanced" = "classic",
): GameConfig => ({
  schemaVersion: GAME_SCHEMA_VERSION,
  mode,
  playerCount,
  roundLimit: mode === "quick" ? roundLimit : null,
  startingCash: 1500,
  passStartReward: 200,
  turnDurationSeconds,
  randomMode,
});

export function createGame(
  config: GameConfig,
  setups: PlayerSetup[],
  rng: RandomSource = cryptoRandom,
  id = crypto.randomUUID(),
): GameState {
  if (setups.length !== config.playerCount)
    fail("INVALID_PLAYERS", "Количество игроков не совпадает с настройками.");
  if (new Set(setups.map((player) => player.id)).size !== setups.length)
    fail("DUPLICATE_PLAYER", "ID игроков должны быть уникальны.");
  const assets = Object.fromEntries(
    BOARD.filter(isOwnable).map((tile) => [
      tile.id,
      { ownerId: null, buildings: 0, mortgaged: false },
    ]),
  ) as Record<string, AssetState>;
  const now = Date.now();
  return {
    schemaVersion: GAME_SCHEMA_VERSION,
    id,
    revision: 0,
    processedCommandIds: [],
    config,
    phase: "awaiting-roll",
    players: setups.map((player) => ({
      ...player,
      cash: config.startingCash,
      position: 0,
      jailTurns: 0,
      jailFreeCards: 0,
      doublesInRow: 0,
      bankrupt: false,
      connected: true,
    })),
    activePlayerIndex: 0,
    round: 1,
    lastDice: null,
    extraRoll: false,
    assets,
    chanceDeck: rng.shuffle(CHANCE_CARDS),
    communityDeck: rng.shuffle(COMMUNITY_CARDS),
    chanceCursor: 0,
    communityCursor: 0,
    pendingPurchase: null,
    auction: null,
    pendingDebt: null,
    pendingTrade: null,
    decisionDeadlineAt:
      config.turnDurationSeconds === null
        ? null
        : now + (config.turnDurationSeconds ?? 90) * 1000,
    tradeWindow: null,
    tradePauseUsed: false,
    winnerId: null,
    log: [
      {
        id: crypto.randomUUID(),
        revision: 0,
        tone: "special",
        text: "Партия началась. Финансовых советов не будет.",
      },
    ],
    createdAt: now,
    updatedAt: now,
    turnStartedAt: now,
  };
}

const requireActive = (state: GameState, playerId: string) => {
  if (activePlayer(state).id !== playerId)
    fail("NOT_YOUR_TURN", "Сейчас ходит другой игрок.");
};

const decisionActorId = (state: GameState): string | undefined => {
  if (state.tradeWindow?.stage === "awaiting-response" && state.pendingTrade)
    return state.pendingTrade.toPlayerId;
  if (state.tradeWindow?.stage === "composing")
    return state.tradeWindow.initiatorId;
  if (state.phase === "auction" && state.auction)
    return state.auction.bidderIds[state.auction.currentBidderIndex];
  if (state.phase === "debt" && state.pendingDebt)
    return state.pendingDebt.playerId;
  return state.players[state.activePlayerIndex]?.id;
};

const nextActiveIndex = (state: GameState, from: number) => {
  for (let offset = 1; offset <= state.players.length; offset += 1) {
    const index = (from + offset) % state.players.length;
    if (!state.players[index].bankrupt) return index;
  }
  return from;
};

export const calculateNetWorth = (
  state: GameState,
  playerId: string,
): number => {
  const player = playerById(state, playerId);
  return Object.entries(state.assets).reduce((total, [tileId, asset]) => {
    if (asset.ownerId !== playerId) return total;
    const tile = BOARD.find((candidate) => candidate.id === tileId)!;
    const landValue = asset.mortgaged
      ? (tile.mortgage ?? 0)
      : (tile.price ?? 0);
    return total + landValue + asset.buildings * (tile.houseCost ?? 0);
  }, player.cash);
};

const finishGame = (state: GameState, events: GameEvent[]) => {
  const contenders = state.players.filter((player) => !player.bankrupt);
  const winner = contenders.reduce(
    (best, player) =>
      calculateNetWorth(state, player.id) > calculateNetWorth(state, best.id)
        ? player
        : best,
    contenders[0],
  );
  state.phase = "finished";
  state.winnerId = winner.id;
  addLog(
    state,
    `${winner.name} становится главным калостным капиталистом!`,
    "good",
  );
  events.push({ type: "game-finished", winnerId: winner.id });
};

const finishAuction = (state: GameState, events: GameEvent[]) => {
  const auction = state.auction!;
  const tile = BOARD.find((candidate) => candidate.id === auction.tileId)!;
  if (auction.highestBidderId) {
    const winner = playerById(state, auction.highestBidderId);
    changeCash(state, winner, -auction.highestBid, events);
    state.assets[auction.tileId].ownerId = winner.id;
    events.push({
      type: "asset-changed",
      tileId: auction.tileId,
      ownerId: winner.id,
    });
    addLog(
      state,
      `${winner.name} забирает «${tile.name}» с аукциона за ${auction.highestBid}К.`,
      "good",
    );
  } else {
    addLog(state, `«${tile.name}» никому не нужен. Даже за бесплатно почти.`);
  }
  state.auction = null;
  state.pendingPurchase = null;
  state.phase = "awaiting-end";
  startDecisionTimer(state, POST_ACTION_SECONDS);
};

const advanceAuction = (state: GameState, events: GameEvent[]) => {
  const auction = state.auction!;
  const activeBidders = auction.bidderIds.filter(
    (id) => !auction.passedIds.includes(id),
  );
  if (
    activeBidders.length === 0 ||
    (auction.highestBidderId &&
      activeBidders.every((id) => id === auction.highestBidderId))
  ) {
    finishAuction(state, events);
    return;
  }
  for (let offset = 1; offset <= auction.bidderIds.length; offset += 1) {
    const index =
      (auction.currentBidderIndex + offset) % auction.bidderIds.length;
    const id = auction.bidderIds[index];
    if (!auction.passedIds.includes(id) && id !== auction.highestBidderId) {
      auction.currentBidderIndex = index;
      startDecisionTimer(state, POST_ACTION_SECONDS);
      return;
    }
  }
  finishAuction(state, events);
};

const validateTrade = (state: GameState, offer: TradeOffer) => {
  const from = playerById(state, offer.fromPlayerId);
  const to = playerById(state, offer.toPlayerId);
  if (from.bankrupt || to.bankrupt || from.id === to.id)
    fail("INVALID_TRADE", "Некорректные участники сделки.");
  if (
    offer.offeredCash < 0 ||
    offer.requestedCash < 0 ||
    from.cash < offer.offeredCash ||
    to.cash < offer.requestedCash
  )
    fail("INVALID_TRADE_CASH", "Недостаточно денег для сделки.");
  const checkTiles = (ids: string[], ownerId: string) =>
    ids.forEach((tileId) => {
      if (assetState(state, tileId).ownerId !== ownerId)
        fail(
          "INVALID_TRADE_ASSET",
          "Актив больше не принадлежит участнику сделки.",
        );
      const tile = BOARD.find((candidate) => candidate.id === tileId)!;
      if (
        tile.group &&
        tilesInGroup(tile.group).some(
          (member) => state.assets[member.id].buildings > 0,
        )
      )
        fail(
          "TRADE_WITH_BUILDINGS",
          "Сначала продайте постройки всей цветовой группы.",
        );
    });
  checkTiles(offer.offeredTileIds, from.id);
  checkTiles(offer.requestedTileIds, to.id);
};

const resolveDebtIfPaid = (state: GameState) => {
  if (!state.pendingDebt) return;
  const debtor = playerById(state, state.pendingDebt.playerId);
  if (debtor.cash >= 0) {
    state.pendingDebt = null;
    state.phase = "awaiting-end";
    startDecisionTimer(state, POST_ACTION_SECONDS);
    addLog(state, `${debtor.name} выкрутился и закрыл долг.`, "good");
  }
};

const chooseBalancedDice = (
  state: GameState,
  playerId: string,
  rng: RandomSource,
): [number, number] => {
  const player = playerById(state, playerId);
  const assets = Object.values(state.assets);
  const ownedShare =
    assets.filter((asset) => asset.ownerId !== null).length / assets.length;
  const outcomes: { dice: [number, number]; weight: number }[] = [];
  let totalWeight = 0;

  for (let first = 1; first <= 6; first += 1) {
    for (let second = 1; second <= 6; second += 1) {
      let die = 0;
      const previewRng: RandomSource = {
        int: () => (die++ === 0 ? first : second),
        shuffle: <T>(items: readonly T[]) => [...items],
      };
      const preview = applyGameCommand(
        { ...state, config: { ...state.config, randomMode: "classic" } },
        {
          type: "roll",
          commandId: crypto.randomUUID(),
          playerId,
          expectedRevision: state.revision,
        },
        previewRng,
      ).state;
      const after = playerById(preview, playerId);
      const cashDelta = after.cash - player.cash;
      // All 36 pairs stay possible; this mode only changes their odds.
      let weight = 100;

      if (preview.phase === "debt" || after.cash < 0) {
        weight = 1;
      } else if (cashDelta < 0 && after.cash < 150) {
        weight = 3;
      } else if (cashDelta < 0 && after.cash < 300) {
        weight = 15;
      } else if (preview.pendingPurchase?.playerId === playerId) {
        const price = BOARD.find(
          (tile) => tile.id === preview.pendingPurchase?.tileId,
        )?.price;
        if (price !== undefined && after.cash - price >= 100) {
          const scarcity = Math.max(0, (ownedShare - 0.65) / 0.35);
          weight = 250 + Math.round(200_000 * scarcity ** 3);
        }
      } else if (cashDelta > 0 && player.cash < 300) {
        weight = 150;
      }

      outcomes.push({ dice: [first, second], weight });
      totalWeight += weight;
    }
  }

  const ticket = rng.int(1, totalWeight);
  let cumulative = 0;
  for (const outcome of outcomes) {
    cumulative += outcome.weight;
    if (ticket <= cumulative) return outcome.dice;
  }
  return outcomes[outcomes.length - 1].dice;
};

export function applyGameCommand(
  state: GameState,
  command: GameCommand,
  rng: RandomSource = cryptoRandom,
): EngineResult {
  if (command.type === "send-reaction")
    return {
      state,
      events: [
        {
          type: "reaction",
          playerId: command.playerId,
          reaction: command.reaction,
        },
      ],
    };
  if (state.processedCommandIds.includes(command.commandId))
    return { state, events: [] };
  if (command.expectedRevision !== state.revision)
    fail("STALE_REVISION", "Состояние партии устарело.");
  if (state.phase === "finished" || state.phase === "paused")
    fail("GAME_NOT_ACTIVE", "Партия сейчас не принимает ходы.");
  playerById(state, command.playerId);
  if (
    state.tradeWindow &&
    ![
      "propose-trade",
      "respond-trade",
      "cancel-trade",
      "expire-decision",
    ].includes(command.type)
  )
    fail("TRADE_ACTIVE", "Сначала завершите текущую сделку.");
  const previousActorId = decisionActorId(state);

  const next = structuredClone(state);
  const events: GameEvent[] = [];
  next.revision += 1;
  next.updatedAt = Date.now();
  next.processedCommandIds = [
    ...next.processedCommandIds.slice(-99),
    command.commandId,
  ];

  switch (command.type) {
    case "roll": {
      requireActive(next, command.playerId);
      if (next.phase !== "awaiting-roll")
        fail("INVALID_PHASE", "Сейчас нельзя бросать кубики.");
      const player = activePlayer(next);
      const dice: [number, number] =
        state.config.randomMode === "balanced"
          ? chooseBalancedDice(state, command.playerId, rng)
          : [rng.int(1, 6), rng.int(1, 6)];
      const isDouble = dice[0] === dice[1];
      next.lastDice = dice;
      next.decisionDeadlineAt = null;
      events.push({ type: "dice-rolled", playerId: player.id, dice });
      addLog(next, `${player.name} выбросил ${dice[0]} + ${dice[1]}.`);

      if (player.jailTurns > 0) {
        if (player.jailFreeCards > 0) {
          player.jailFreeCards -= 1;
          player.jailTurns = 0;
          addLog(
            next,
            `${player.name} использует карточку выхода из бана.`,
            "good",
          );
        } else if (isDouble) {
          player.jailTurns = 0;
          addLog(
            next,
            `${player.name} выбросил дубль и вышел из бана.`,
            "good",
          );
        } else if (player.jailTurns >= 3) {
          changeCash(next, player, -50, events);
          player.jailTurns = 0;
          addLog(next, `${player.name} заплатил 50К и вышел из бана.`);
        } else {
          player.jailTurns += 1;
          next.phase = "awaiting-end";
          break;
        }
      }

      player.doublesInRow = isDouble ? player.doublesInRow + 1 : 0;
      if (player.doublesInRow >= 3) {
        sendToJail(next, player, events);
        next.phase = "awaiting-end";
        break;
      }
      next.extraRoll = isDouble;
      moveTo(next, player, player.position + dice[0] + dice[1], events);
      resolveLanding(next, player, dice[0] + dice[1], rng, events);
      break;
    }
    case "pay-jail": {
      requireActive(next, command.playerId);
      if (next.phase !== "awaiting-roll")
        fail("INVALID_PHASE", "Сейчас нельзя выкупиться из бана.");
      const player = activePlayer(next);
      if (player.jailTurns <= 0 || player.cash < 50)
        fail("INVALID_JAIL_PAYMENT", "Для выкупа из бана нужно 50К.");
      changeCash(next, player, -50, events);
      player.jailTurns = 0;
      addLog(
        next,
        `${player.name} сразу платит 50К и выходит из бана.`,
        "good",
      );
      break;
    }
    case "buy": {
      requireActive(next, command.playerId);
      const pending = next.pendingPurchase;
      if (
        next.phase !== "awaiting-purchase" ||
        !pending ||
        pending.playerId !== command.playerId
      )
        fail("INVALID_PHASE", "Сейчас нечего покупать.");
      const tile = BOARD.find((candidate) => candidate.id === pending.tileId)!;
      const player = playerById(next, command.playerId);
      if (player.cash < (tile.price ?? 0))
        fail("NOT_ENOUGH_CASH", "Недостаточно денег.");
      changeCash(next, player, -(tile.price ?? 0), events);
      next.assets[tile.id].ownerId = player.id;
      next.pendingPurchase = null;
      next.phase = "awaiting-end";
      events.push({
        type: "asset-changed",
        tileId: tile.id,
        ownerId: player.id,
      });
      addLog(
        next,
        `${player.name} покупает «${tile.name}» за ${tile.price}К.`,
        "good",
      );
      break;
    }
    case "decline-purchase": {
      requireActive(next, command.playerId);
      const pending = next.pendingPurchase;
      if (next.phase !== "awaiting-purchase" || !pending)
        fail("INVALID_PHASE", "Сейчас нечего выставлять на аукцион.");
      const tile = BOARD.find((candidate) => candidate.id === pending.tileId)!;
      const bidderIds = next.players
        .filter(
          (player) =>
            player.id !== pending.playerId &&
            !player.bankrupt &&
            player.cash >= (tile.price ?? 0),
        )
        .map((player) => player.id);
      next.auction = {
        tileId: pending.tileId,
        bidderIds,
        currentBidderIndex: 0,
        highestBid: tile.price ?? 0,
        highestBidderId: null,
        passedIds: [],
      };
      next.phase = "auction";
      startDecisionTimer(next, POST_ACTION_SECONDS);
      addLog(
        next,
        `Начинается аукцион. Ставки, интриги, неловкое молчание.`,
        "special",
      );
      if (bidderIds.length === 0) finishAuction(next, events);
      break;
    }
    case "place-bid": {
      if (next.phase !== "auction" || !next.auction)
        fail("INVALID_PHASE", "Аукцион не идёт.");
      const bidderId = next.auction.bidderIds[next.auction.currentBidderIndex];
      if (bidderId !== command.playerId)
        fail("NOT_YOUR_TURN", "Сейчас ставка другого игрока.");
      const bidder = playerById(next, command.playerId);
      const minimumBid = next.auction.highestBidderId
        ? next.auction.highestBid + 1
        : next.auction.highestBid;
      if (
        !Number.isInteger(command.amount) ||
        command.amount < minimumBid ||
        command.amount > bidder.cash
      )
        fail(
          "INVALID_BID",
          "Первая ставка — не ниже цены актива, следующая — выше текущей и не больше баланса.",
        );
      next.auction.highestBid = command.amount;
      next.auction.highestBidderId = bidder.id;
      events.push({ type: "auction-updated", tileId: next.auction.tileId });
      addLog(next, `${bidder.name} ставит ${command.amount}К.`);
      advanceAuction(next, events);
      break;
    }
    case "pass-auction": {
      if (next.phase !== "auction" || !next.auction)
        fail("INVALID_PHASE", "Аукцион не идёт.");
      const bidderId = next.auction.bidderIds[next.auction.currentBidderIndex];
      if (bidderId !== command.playerId)
        fail("NOT_YOUR_TURN", "Сейчас решение другого игрока.");
      next.auction.passedIds.push(command.playerId);
      addLog(
        next,
        `${playerById(next, command.playerId).name} выходит из аукциона.`,
      );
      advanceAuction(next, events);
      break;
    }
    case "end-turn": {
      requireActive(next, command.playerId);
      if (next.phase !== "awaiting-end")
        fail("INVALID_PHASE", "Ход пока нельзя завершить.");
      if (next.extraRoll) {
        next.extraRoll = false;
        next.phase = "awaiting-roll";
        startDecisionTimer(next, POST_ACTION_SECONDS);
        addLog(
          next,
          `Дубль: ${activePlayer(next).name} получает дополнительный бросок.`,
          "good",
        );
      } else {
        const previous = next.activePlayerIndex;
        next.activePlayerIndex = nextActiveIndex(next, previous);
        if (next.activePlayerIndex <= previous) next.round += 1;
        if (
          next.config.mode === "quick" &&
          next.config.roundLimit &&
          next.round > next.config.roundLimit
        ) {
          finishGame(next, events);
          break;
        }
        next.phase = "awaiting-roll";
        next.tradePauseUsed = false;
        startDecisionTimer(next, next.config.turnDurationSeconds ?? 90);
        activePlayer(next).doublesInRow = 0;
        addLog(next, `Ходит ${activePlayer(next).name}.`, "special");
        events.push({ type: "turn-changed", playerId: activePlayer(next).id });
      }
      break;
    }
    case "build": {
      requireActive(next, command.playerId);
      if (!(["awaiting-roll", "awaiting-end"] as string[]).includes(next.phase))
        fail("INVALID_PHASE", "Сейчас нельзя строить.");
      const tile = BOARD.find((candidate) => candidate.id === command.tileId);
      if (!tile || !tile.group || tile.kind !== "property")
        fail("INVALID_ASSET", "Здесь нельзя строить.");
      const asset = assetState(next, tile.id);
      if (
        asset.ownerId !== command.playerId ||
        !ownsFullGroup(next, command.playerId, tile.id)
      )
        fail("NO_MONOPOLY", "Нужна вся цветовая группа.");
      const groupAssets = tilesInGroup(tile.group).map(
        (member) => next.assets[member.id],
      );
      if (groupAssets.some((candidate) => candidate.mortgaged))
        fail("MORTGAGED_GROUP", "Сначала выкупите заложенные активы группы.");
      if (
        asset.buildings >= 5 ||
        asset.buildings !==
          Math.min(...groupAssets.map((candidate) => candidate.buildings))
      )
        fail("UNEVEN_BUILD", "Стройте филиалы равномерно.");
      const player = playerById(next, command.playerId);
      const cost = tile.houseCost ?? 0;
      if (player.cash < cost) fail("NOT_ENOUGH_CASH", "Недостаточно денег.");
      changeCash(next, player, -cost, events);
      asset.buildings += 1;
      addLog(
        next,
        `${player.name} улучшает «${tile.name}» за ${cost}К.`,
        "good",
      );
      break;
    }
    case "sell-building": {
      requireActive(next, command.playerId);
      const tile = BOARD.find((candidate) => candidate.id === command.tileId);
      if (!tile || !tile.group || tile.kind !== "property")
        fail("INVALID_ASSET", "Здесь нет построек.");
      const asset = assetState(next, tile.id);
      const groupAssets = tilesInGroup(tile.group).map(
        (member) => next.assets[member.id],
      );
      if (
        asset.ownerId !== command.playerId ||
        asset.buildings <= 0 ||
        asset.buildings !==
          Math.max(...groupAssets.map((candidate) => candidate.buildings))
      )
        fail("UNEVEN_SELL", "Продавайте постройки равномерно.");
      asset.buildings -= 1;
      changeCash(
        next,
        playerById(next, command.playerId),
        Math.floor((tile.houseCost ?? 0) / 2),
        events,
      );
      resolveDebtIfPaid(next);
      break;
    }
    case "mortgage": {
      requireActive(next, command.playerId);
      const tile = BOARD.find((candidate) => candidate.id === command.tileId)!;
      const asset = assetState(next, tile.id);
      if (asset.ownerId !== command.playerId || asset.mortgaged)
        fail("INVALID_MORTGAGE", "Актив нельзя заложить.");
      if (
        tile.group &&
        tilesInGroup(tile.group).some(
          (member) => next.assets[member.id].buildings > 0,
        )
      )
        fail("BUILDINGS_PRESENT", "Сначала продайте постройки всей группы.");
      asset.mortgaged = true;
      changeCash(
        next,
        playerById(next, command.playerId),
        tile.mortgage ?? 0,
        events,
      );
      addLog(
        next,
        `${playerById(next, command.playerId).name} закладывает «${tile.name}».`,
      );
      resolveDebtIfPaid(next);
      break;
    }
    case "unmortgage": {
      requireActive(next, command.playerId);
      if (next.phase === "debt") fail("IN_DEBT", "Сначала закройте долг.");
      const tile = BOARD.find((candidate) => candidate.id === command.tileId)!;
      const asset = assetState(next, tile.id);
      const cost = Math.ceil((tile.mortgage ?? 0) * 1.1);
      const player = playerById(next, command.playerId);
      if (asset.ownerId !== player.id || !asset.mortgaged || player.cash < cost)
        fail("INVALID_UNMORTGAGE", "Актив нельзя выкупить.");
      asset.mortgaged = false;
      changeCash(next, player, -cost, events);
      addLog(
        next,
        `${player.name} выкупает «${tile.name}» за ${cost}К.`,
        "good",
      );
      break;
    }
    case "propose-trade": {
      requireActive(next, command.playerId);
      if (
        !next.tradeWindow ||
        next.tradeWindow.stage !== "composing" ||
        next.tradeWindow.initiatorId !== command.playerId
      )
        fail("TRADE_NOT_STARTED", "Сначала откройте режим сделки.");
      if (next.pendingTrade)
        fail("TRADE_PENDING", "Сначала завершите текущую сделку.");
      if (command.offer.fromPlayerId !== command.playerId)
        fail("INVALID_TRADE", "Нельзя предложить сделку от чужого имени.");
      validateTrade(next, command.offer);
      next.pendingTrade = structuredClone(command.offer);
      next.tradeWindow.stage = "awaiting-response";
      next.tradeWindow.deadlineAt =
        next.config.turnDurationSeconds === null
          ? null
          : next.updatedAt + TRADE_SECONDS * 1000;
      events.push({ type: "trade-updated", tradeId: command.offer.id });
      addLog(
        next,
        `${playerById(next, command.playerId).name} предлагает сделку игроку ${playerById(next, command.offer.toPlayerId).name}.`,
        "special",
      );
      break;
    }
    case "respond-trade": {
      const offer = next.pendingTrade;
      if (!offer || offer.toPlayerId !== command.playerId)
        fail("INVALID_TRADE", "Для вас нет активной сделки.");
      if (command.accept) {
        validateTrade(next, offer);
        const from = playerById(next, offer.fromPlayerId);
        const to = playerById(next, offer.toPlayerId);
        changeCash(
          next,
          from,
          -offer.offeredCash + offer.requestedCash,
          events,
        );
        changeCash(next, to, offer.offeredCash - offer.requestedCash, events);
        offer.offeredTileIds.forEach((tileId) => {
          next.assets[tileId].ownerId = to.id;
        });
        offer.requestedTileIds.forEach((tileId) => {
          next.assets[tileId].ownerId = from.id;
        });
        addLog(next, `${to.name} принимает сделку. Рынок одобряет.`, "good");
      } else {
        addLog(
          next,
          `${playerById(next, command.playerId).name} отклоняет сделку.`,
        );
      }
      events.push({
        type: "trade-updated",
        tradeId: offer.id,
        accepted: command.accept,
      });
      next.pendingTrade = null;
      if (next.tradeWindow) {
        next.decisionDeadlineAt =
          next.config.turnDurationSeconds === null
            ? null
            : next.updatedAt + next.tradeWindow.resumeRemainingMs;
        next.tradeWindow = null;
      }
      break;
    }
    case "begin-trade": {
      requireActive(next, command.playerId);
      if (!(["awaiting-roll", "awaiting-end"] as string[]).includes(next.phase))
        fail("INVALID_PHASE", "Сейчас нельзя начинать сделку.");
      if (next.tradePauseUsed)
        fail(
          "TRADE_PAUSE_USED",
          "Пауза на сделку в этом ходу уже использована.",
        );
      next.tradePauseUsed = true;
      next.tradeWindow = {
        initiatorId: command.playerId,
        stage: "composing",
        deadlineAt:
          next.config.turnDurationSeconds === null
            ? null
            : next.updatedAt + TRADE_SECONDS * 1000,
        resumeRemainingMs: Math.max(
          0,
          (next.decisionDeadlineAt ?? next.updatedAt) - next.updatedAt,
        ),
      };
      next.decisionDeadlineAt = null;
      addLog(
        next,
        `${playerById(next, command.playerId).name} собирает сделку.`,
      );
      break;
    }
    case "cancel-trade": {
      if (
        !next.tradeWindow ||
        next.tradeWindow.stage !== "composing" ||
        next.tradeWindow.initiatorId !== command.playerId
      )
        fail("INVALID_TRADE", "Эту сделку нельзя закрыть.");
      next.decisionDeadlineAt =
        next.config.turnDurationSeconds === null
          ? null
          : next.updatedAt + next.tradeWindow.resumeRemainingMs;
      next.tradeWindow = null;
      break;
    }
    case "start-decision-timer": {
      requireActive(next, command.playerId);
      if (
        next.decisionDeadlineAt ||
        next.tradeWindow ||
        !(
          ["awaiting-roll", "awaiting-purchase", "awaiting-end"] as string[]
        ).includes(next.phase)
      )
        fail("TIMER_ALREADY_STARTED", "Таймер решения уже запущен.");
      startDecisionTimer(
        next,
        next.phase === "awaiting-roll"
          ? (next.config.turnDurationSeconds ?? 90)
          : POST_ACTION_SECONDS,
      );
      break;
    }
    case "expire-decision": {
      const deadline = next.tradeWindow?.deadlineAt ?? next.decisionDeadlineAt;
      if (!deadline || next.updatedAt < deadline)
        fail("TIMER_NOT_EXPIRED", "Время на решение ещё не истекло.");
      if (decisionActorId(next) !== command.playerId)
        fail("NOT_YOUR_TURN", "Сейчас решение другого игрока.");
      if (next.tradeWindow) {
        if (next.tradeWindow.stage === "awaiting-response" && next.pendingTrade)
          addLog(
            next,
            `${playerById(next, next.pendingTrade.toPlayerId).name} не ответил на сделку.`,
          );
        next.pendingTrade = null;
        next.decisionDeadlineAt =
          next.config.turnDurationSeconds === null
            ? null
            : next.updatedAt + next.tradeWindow.resumeRemainingMs;
        next.tradeWindow = null;
        break;
      }
      if (next.phase === "awaiting-purchase") {
        const pending = next.pendingPurchase!;
        const tile = BOARD.find(
          (candidate) => candidate.id === pending.tileId,
        )!;
        const bidderIds = next.players
          .filter(
            (player) =>
              player.id !== pending.playerId &&
              !player.bankrupt &&
              player.cash >= (tile.price ?? 0),
          )
          .map((player) => player.id);
        next.auction = {
          tileId: pending.tileId,
          bidderIds,
          currentBidderIndex: 0,
          highestBid: tile.price ?? 0,
          highestBidderId: null,
          passedIds: [],
        };
        next.phase = "auction";
        startDecisionTimer(next, POST_ACTION_SECONDS);
        addLog(next, "Время вышло — актив отправляется на аукцион.", "special");
        if (bidderIds.length === 0) finishAuction(next, events);
        break;
      }
      if (next.phase === "auction" && next.auction) {
        next.auction.passedIds.push(command.playerId);
        addLog(
          next,
          `${playerById(next, command.playerId).name} не успел и пасует.`,
        );
        advanceAuction(next, events);
        break;
      }
      if (next.phase !== "awaiting-roll" && next.phase !== "awaiting-end")
        fail("INVALID_PHASE", "Для этой фазы нет автодействия.");
      next.extraRoll = false;
      const previous = next.activePlayerIndex;
      next.activePlayerIndex = nextActiveIndex(next, previous);
      if (next.activePlayerIndex <= previous) next.round += 1;
      next.phase = "awaiting-roll";
      next.tradePauseUsed = false;
      activePlayer(next).doublesInRow = 0;
      if (
        next.config.mode === "quick" &&
        next.config.roundLimit &&
        next.round > next.config.roundLimit
      ) {
        finishGame(next, events);
        break;
      }
      startDecisionTimer(next, next.config.turnDurationSeconds ?? 90);
      addLog(next, `Время вышло. Ходит ${activePlayer(next).name}.`, "special");
      events.push({ type: "turn-changed", playerId: activePlayer(next).id });
      break;
    }
    case "declare-bankruptcy": {
      const debt = next.pendingDebt;
      if (next.phase !== "debt" || !debt || debt.playerId !== command.playerId)
        fail("NO_DEBT", "Объявлять банкротство сейчас не нужно.");
      const debtor = playerById(next, command.playerId);
      if (debt.creditorId && debtor.cash < 0)
        changeCash(
          next,
          playerById(next, debt.creditorId),
          debtor.cash,
          events,
        );
      debtor.cash = 0;
      debtor.bankrupt = true;
      Object.entries(next.assets).forEach(([tileId, asset]) => {
        if (asset.ownerId !== debtor.id) return;
        asset.ownerId = null;
        asset.buildings = 0;
        asset.mortgaged = false;
        events.push({ type: "asset-changed", tileId, ownerId: null });
      });
      if (
        next.pendingTrade &&
        [next.pendingTrade.fromPlayerId, next.pendingTrade.toPlayerId].includes(
          debtor.id,
        )
      ) {
        next.pendingTrade = null;
        next.tradeWindow = null;
      }
      next.pendingDebt = null;
      events.push({ type: "bankrupt", playerId: debtor.id });
      addLog(
        next,
        `${debtor.name} объявляет банкротство. Пресс-служба недоступна.`,
        "bad",
      );
      if (next.players.filter((player) => !player.bankrupt).length === 1)
        finishGame(next, events);
      else {
        next.activePlayerIndex = nextActiveIndex(next, next.activePlayerIndex);
        next.phase = "awaiting-roll";
        next.tradePauseUsed = false;
        startDecisionTimer(next, next.config.turnDurationSeconds ?? 90);
      }
      break;
    }
  }

  if (
    next.phase !== "finished" &&
    next.phase !== "paused" &&
    decisionActorId(next) !== previousActorId
  )
    next.turnStartedAt = next.updatedAt;

  events.push({ type: "snapshot", revision: next.revision });
  return { state: next, events };
}
