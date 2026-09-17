import { BOARD, tilesInGroup } from "./board";
import type { GameState, TradeOffer } from "./types";

export type BotDecision =
  | {
      type:
        | "roll"
        | "pay-jail"
        | "buy"
        | "decline-purchase"
        | "pass-auction"
        | "end-turn"
        | "declare-bankruptcy";
    }
  | { type: "place-bid"; amount: number }
  | { type: "build" | "sell-building" | "mortgage"; tileId: string }
  | { type: "respond-trade"; accept: boolean };

const tileValue = (state: GameState, tileId: string) => {
  const tile = BOARD.find((candidate) => candidate.id === tileId)!;
  const asset = state.assets[tileId];
  return asset?.mortgaged ? (tile.mortgage ?? 0) : (tile.price ?? 0);
};

const acceptTrade = (state: GameState, offer: TradeOffer) => {
  const botReceives =
    offer.offeredCash +
    offer.offeredTileIds.reduce((total, id) => total + tileValue(state, id), 0);
  const botGives =
    offer.requestedCash +
    offer.requestedTileIds.reduce(
      (total, id) => total + tileValue(state, id),
      0,
    );
  return botReceives >= botGives && botReceives + botGives > 0;
};

const buildableTile = (state: GameState, playerId: string, cash: number) =>
  BOARD.filter(
    (tile) =>
      tile.kind === "property" &&
      tile.group &&
      state.assets[tile.id].ownerId === playerId &&
      cash - (tile.houseCost ?? 0) >= 200 &&
      state.assets[tile.id].buildings < 5 &&
      tilesInGroup(tile.group).every(
        (member) =>
          state.assets[member.id].ownerId === playerId &&
          !state.assets[member.id].mortgaged,
      ) &&
      state.assets[tile.id].buildings ===
        Math.min(
          ...tilesInGroup(tile.group).map(
            (member) => state.assets[member.id].buildings,
          ),
        ),
  ).sort((a, b) => (b.rents?.[1] ?? 0) - (a.rents?.[1] ?? 0))[0];

const debtAction = (state: GameState, playerId: string): BotDecision => {
  const owned = BOARD.filter(
    (tile) => state.assets[tile.id]?.ownerId === playerId,
  );
  const building = owned
    .filter((tile) => state.assets[tile.id].buildings > 0)
    .sort(
      (a, b) => state.assets[b.id].buildings - state.assets[a.id].buildings,
    )[0];
  if (building) return { type: "sell-building", tileId: building.id };
  const mortgage = owned
    .filter((tile) => !state.assets[tile.id].mortgaged)
    .sort((a, b) => (b.mortgage ?? 0) - (a.mortgage ?? 0))[0];
  return mortgage
    ? { type: "mortgage", tileId: mortgage.id }
    : { type: "declare-bankruptcy" };
};

export function botActorId(state: GameState): string | undefined {
  if (state.tradeWindow?.stage === "awaiting-response" && state.pendingTrade)
    return state.pendingTrade.toPlayerId;
  if (state.phase === "auction" && state.auction)
    return state.auction.bidderIds[state.auction.currentBidderIndex];
  if (state.phase === "debt") return state.pendingDebt?.playerId;
  return state.players[state.activePlayerIndex]?.id;
}

export function chooseBotAction(state: GameState): BotDecision | null {
  if (state.phase === "paused" || state.phase === "finished") return null;
  if (state.tradeWindow?.stage === "awaiting-response" && state.pendingTrade) {
    const recipient = state.players.find(
      (player) => player.id === state.pendingTrade!.toPlayerId,
    );
    return recipient?.isBot
      ? {
          type: "respond-trade",
          accept: acceptTrade(state, state.pendingTrade),
        }
      : null;
  }
  if (state.tradeWindow) return null;

  const actorId = botActorId(state);
  const player = state.players.find((candidate) => candidate.id === actorId);
  if (!player?.isBot || player.bankrupt) return null;

  if (state.phase === "debt") return debtAction(state, player.id);
  if (state.phase === "auction" && state.auction) {
    const minimum = state.auction.highestBidderId
      ? state.auction.highestBid + 10
      : state.auction.highestBid;
    const tile = BOARD.find(
      (candidate) => candidate.id === state.auction!.tileId,
    )!;
    const limit = Math.min(
      player.cash - 120,
      Math.floor((tile.price ?? 0) * 1.5),
    );
    return minimum <= limit
      ? { type: "place-bid", amount: minimum }
      : { type: "pass-auction" };
  }
  if (state.phase === "awaiting-purchase" && state.pendingPurchase) {
    const tile = BOARD.find(
      (candidate) => candidate.id === state.pendingPurchase!.tileId,
    )!;
    return player.cash - (tile.price ?? 0) >= 180
      ? { type: "buy" }
      : { type: "decline-purchase" };
  }
  if (state.phase === "awaiting-roll") {
    if (
      player.jailTurns > 0 &&
      player.jailFreeCards === 0 &&
      player.cash >= 250
    )
      return { type: "pay-jail" };
    return { type: "roll" };
  }
  if (state.phase === "awaiting-end") {
    const tile = buildableTile(state, player.id, player.cash);
    return tile ? { type: "build", tileId: tile.id } : { type: "end-turn" };
  }
  return null;
}
