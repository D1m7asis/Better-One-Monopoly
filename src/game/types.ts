export const GAME_SCHEMA_VERSION = 1 as const;

export type GameMode = "full" | "quick";
export type RandomMode = "classic" | "balanced";
export type PlayerCount = 2 | 3 | 4 | 5 | 6;
export type GamePhase =
  | "awaiting-roll"
  | "awaiting-purchase"
  | "auction"
  | "debt"
  | "awaiting-end"
  | "finished"
  | "paused";

export type ResumableGamePhase = Exclude<GamePhase, "finished" | "paused">;

export type TileKind =
  | "start"
  | "property"
  | "transit"
  | "utility"
  | "chance"
  | "community"
  | "tax"
  | "jail"
  | "parking"
  | "go-to-jail";

export type PropertyGroup =
  | "glitch"
  | "wifi"
  | "cringe"
  | "hustle"
  | "rage"
  | "chill"
  | "flex"
  | "legend";

export interface BoardTile {
  id: string;
  index: number;
  kind: TileKind;
  name: string;
  subtitle?: string;
  icon: string;
  group?: PropertyGroup;
  price?: number;
  mortgage?: number;
  houseCost?: number;
  rents?: number[];
  amount?: number;
}

export interface GameConfig {
  schemaVersion: typeof GAME_SCHEMA_VERSION;
  mode: GameMode;
  playerCount: PlayerCount;
  roundLimit: 20 | 30 | 40 | null;
  startingCash: number;
  passStartReward: number;
  turnDurationSeconds?: 60 | 90 | 120 | null;
  randomMode?: RandomMode;
}

export interface PlayerSetup {
  id: string;
  name: string;
  token: string;
  color: string;
  isBot?: boolean;
}

export interface Player extends PlayerSetup {
  cash: number;
  position: number;
  jailTurns: number;
  jailFreeCards: number;
  doublesInRow: number;
  bankrupt: boolean;
  connected: boolean;
}

export interface AssetState {
  ownerId: string | null;
  buildings: number;
  mortgaged: boolean;
}

export interface PendingPurchase {
  tileId: string;
  playerId: string;
}

export interface AuctionState {
  tileId: string;
  bidderIds: string[];
  currentBidderIndex: number;
  highestBid: number;
  highestBidderId: string | null;
  passedIds: string[];
}

export interface PendingDebt {
  playerId: string;
  creditorId: string | null;
  amount: number;
}

export interface TradeOffer {
  id: string;
  fromPlayerId: string;
  toPlayerId: string;
  offeredCash: number;
  requestedCash: number;
  offeredTileIds: string[];
  requestedTileIds: string[];
}

export interface TradeWindow {
  initiatorId: string;
  stage: "composing" | "awaiting-response";
  deadlineAt: number | null;
  resumeRemainingMs: number;
}

export interface LogEntry {
  id: string;
  revision: number;
  tone: "neutral" | "good" | "bad" | "special";
  text: string;
}

export interface GameState {
  schemaVersion: typeof GAME_SCHEMA_VERSION;
  id: string;
  revision: number;
  processedCommandIds: string[];
  config: GameConfig;
  phase: GamePhase;
  resumePhase?: ResumableGamePhase;
  players: Player[];
  activePlayerIndex: number;
  round: number;
  lastDice: [number, number] | null;
  extraRoll: boolean;
  assets: Record<string, AssetState>;
  chanceDeck: string[];
  communityDeck: string[];
  chanceCursor: number;
  communityCursor: number;
  pendingPurchase: PendingPurchase | null;
  auction: AuctionState | null;
  pendingDebt: PendingDebt | null;
  pendingTrade: TradeOffer | null;
  decisionDeadlineAt?: number | null;
  tradeWindow?: TradeWindow | null;
  tradePauseUsed?: boolean;
  winnerId: string | null;
  log: LogEntry[];
  createdAt: number;
  updatedAt: number;
  turnStartedAt?: number;
}

interface CommandBase {
  commandId: string;
  playerId: string;
  expectedRevision: number;
}

export type GameCommand =
  | (CommandBase & { type: "roll" })
  | (CommandBase & { type: "pay-jail" })
  | (CommandBase & { type: "buy" })
  | (CommandBase & { type: "decline-purchase" })
  | (CommandBase & { type: "place-bid"; amount: number })
  | (CommandBase & { type: "pass-auction" })
  | (CommandBase & { type: "end-turn" })
  | (CommandBase & { type: "build"; tileId: string })
  | (CommandBase & { type: "sell-building"; tileId: string })
  | (CommandBase & { type: "mortgage"; tileId: string })
  | (CommandBase & { type: "unmortgage"; tileId: string })
  | (CommandBase & { type: "propose-trade"; offer: TradeOffer })
  | (CommandBase & { type: "respond-trade"; accept: boolean })
  | (CommandBase & { type: "begin-trade" })
  | (CommandBase & { type: "cancel-trade" })
  | (CommandBase & { type: "start-decision-timer" })
  | (CommandBase & { type: "expire-decision" })
  | (CommandBase & { type: "declare-bankruptcy" })
  | (CommandBase & { type: "send-reaction"; reaction: string });

export type GameEvent =
  | { type: "dice-rolled"; playerId: string; dice: [number, number] }
  | { type: "player-moved"; playerId: string; from: number; to: number }
  | { type: "cash-changed"; playerId: string; amount: number }
  | { type: "asset-changed"; tileId: string; ownerId: string | null }
  | { type: "card-drawn"; playerId: string; cardId: string }
  | { type: "auction-updated"; tileId: string }
  | { type: "trade-updated"; tradeId: string; accepted?: boolean }
  | { type: "bankrupt"; playerId: string }
  | { type: "turn-changed"; playerId: string }
  | { type: "game-finished"; winnerId: string }
  | { type: "reaction"; playerId: string; reaction: string }
  | { type: "snapshot"; revision: number };

export interface EngineResult {
  state: GameState;
  events: GameEvent[];
}

export interface RandomSource {
  int(min: number, max: number): number;
  shuffle<T>(items: readonly T[]): T[];
}

export type ConnectionState =
  "offline" | "connecting" | "connected" | "reconnecting" | "failed";

export type DiagnosticCategory =
  "transport" | "signaling" | "channel" | "game" | "animation" | "error";

export type DiagnosticDetails = Record<
  string,
  string | number | boolean | null
>;

export interface Transport {
  readonly connectionState: ConnectionState;
  sendCommand(command: GameCommand): Promise<void>;
  subscribe(
    listener: (state: GameState, events: GameEvent[]) => void,
  ): () => void;
  requestSnapshot(): Promise<void>;
  subscribeStatus?(listener: (state: ConnectionState) => void): () => void;
  reportDiagnostic?(
    category: DiagnosticCategory,
    event: string,
    details?: DiagnosticDetails,
    revision?: number,
  ): void;
  extendReconnectWait?(): void;
  finishDisconnectedGame?(): Promise<void>;
  close(): void;
}
