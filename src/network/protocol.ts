import { z } from "zod";
import type { GameCommand, GameEvent, GameState } from "@/game/types";

export const signalPayloadSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }),
  z.object({ type: z.literal("offer"), sdp: z.string().max(200_000) }),
  z.object({ type: z.literal("answer"), sdp: z.string().max(200_000) }),
  z.object({
    type: z.literal("candidate"),
    candidate: z.object({
      candidate: z.string().max(20_000),
      sdpMid: z.string().nullable().optional(),
      sdpMLineIndex: z.number().int().nullable().optional(),
      usernameFragment: z.string().nullable().optional(),
    }),
  }),
]);

export type SignalPayload = z.infer<typeof signalPayloadSchema>;

export type ChannelMessage =
  | { type: "command"; command: GameCommand }
  | { type: "state"; state: GameState; events: GameEvent[] }
  | { type: "snapshot-request" }
  | { type: "ping"; sentAt: number };

const commandBase = {
  commandId: z.string().min(1).max(100),
  playerId: z.string().min(1).max(100),
  expectedRevision: z.number().int().nonnegative(),
};

const tradeOfferSchema = z.object({
  id: z.string().min(1).max(100),
  fromPlayerId: z.string().min(1).max(100),
  toPlayerId: z.string().min(1).max(100),
  offeredCash: z.number().int().nonnegative(),
  requestedCash: z.number().int().nonnegative(),
  offeredTileIds: z.array(z.string()).max(40),
  requestedTileIds: z.array(z.string()).max(40),
});

const commandSchema = z.discriminatedUnion("type", [
  z.object({ ...commandBase, type: z.literal("roll") }),
  z.object({ ...commandBase, type: z.literal("pay-jail") }),
  z.object({ ...commandBase, type: z.literal("buy") }),
  z.object({ ...commandBase, type: z.literal("decline-purchase") }),
  z.object({ ...commandBase, type: z.literal("pass-auction") }),
  z.object({ ...commandBase, type: z.literal("end-turn") }),
  z.object({ ...commandBase, type: z.literal("declare-bankruptcy") }),
  z.object({ ...commandBase, type: z.literal("begin-trade") }),
  z.object({ ...commandBase, type: z.literal("cancel-trade") }),
  z.object({ ...commandBase, type: z.literal("start-decision-timer") }),
  z.object({ ...commandBase, type: z.literal("expire-decision") }),
  z.object({
    ...commandBase,
    type: z.literal("place-bid"),
    amount: z.number().int().positive(),
  }),
  z.object({
    ...commandBase,
    type: z.literal("build"),
    tileId: z.string().min(1).max(100),
  }),
  z.object({
    ...commandBase,
    type: z.literal("sell-building"),
    tileId: z.string().min(1).max(100),
  }),
  z.object({
    ...commandBase,
    type: z.literal("mortgage"),
    tileId: z.string().min(1).max(100),
  }),
  z.object({
    ...commandBase,
    type: z.literal("unmortgage"),
    tileId: z.string().min(1).max(100),
  }),
  z.object({
    ...commandBase,
    type: z.literal("propose-trade"),
    offer: tradeOfferSchema,
  }),
  z.object({
    ...commandBase,
    type: z.literal("respond-trade"),
    accept: z.boolean(),
  }),
  z.object({
    ...commandBase,
    type: z.literal("send-reaction"),
    reaction: z.string().min(1).max(12),
  }),
]);

const eventSchema = z.object({ type: z.string().min(1).max(40) }).passthrough();
const playerSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  token: z.string().min(1),
  color: z.string().min(1),
  cash: z.number().finite(),
  position: z.number().int().min(0).max(39),
  jailTurns: z.number().int().nonnegative(),
  jailFreeCards: z.number().int().nonnegative(),
  doublesInRow: z.number().int().nonnegative(),
  bankrupt: z.boolean(),
  connected: z.boolean(),
  isBot: z.boolean().optional(),
});

const gameStateSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  revision: z.number().int().nonnegative(),
  processedCommandIds: z.array(z.string()).max(500),
  config: z.object({
    schemaVersion: z.literal(1),
    mode: z.enum(["full", "quick"]),
    playerCount: z.union([
      z.literal(2),
      z.literal(3),
      z.literal(4),
      z.literal(5),
      z.literal(6),
    ]),
    roundLimit: z.union([
      z.literal(20),
      z.literal(30),
      z.literal(40),
      z.null(),
    ]),
    startingCash: z.number().positive(),
    passStartReward: z.number().nonnegative(),
    turnDurationSeconds: z
      .union([z.literal(60), z.literal(90), z.literal(120), z.null()])
      .optional(),
    randomMode: z.enum(["classic", "balanced"]).optional(),
  }),
  phase: z.enum([
    "awaiting-roll",
    "awaiting-purchase",
    "auction",
    "debt",
    "awaiting-end",
    "finished",
    "paused",
  ]),
  resumePhase: z
    .enum([
      "awaiting-roll",
      "awaiting-purchase",
      "auction",
      "debt",
      "awaiting-end",
    ])
    .optional(),
  players: z.array(playerSchema).min(2).max(6),
  activePlayerIndex: z.number().int().min(0).max(5),
  round: z.number().int().positive(),
  lastDice: z
    .tuple([z.number().int().min(1).max(6), z.number().int().min(1).max(6)])
    .nullable(),
  extraRoll: z.boolean(),
  assets: z.record(
    z.string(),
    z.object({
      ownerId: z.string().nullable(),
      buildings: z.number().int().min(0).max(5),
      mortgaged: z.boolean(),
    }),
  ),
  chanceDeck: z.array(z.string()),
  communityDeck: z.array(z.string()),
  chanceCursor: z.number().int().nonnegative(),
  communityCursor: z.number().int().nonnegative(),
  pendingPurchase: z
    .object({ tileId: z.string(), playerId: z.string() })
    .nullable(),
  auction: z
    .object({
      tileId: z.string(),
      bidderIds: z.array(z.string()),
      currentBidderIndex: z.number().int().nonnegative(),
      highestBid: z.number().int().nonnegative(),
      highestBidderId: z.string().nullable(),
      passedIds: z.array(z.string()),
    })
    .nullable(),
  pendingDebt: z
    .object({
      playerId: z.string(),
      creditorId: z.string().nullable(),
      amount: z.number().nonnegative(),
    })
    .nullable(),
  pendingTrade: tradeOfferSchema.nullable(),
  decisionDeadlineAt: z.number().positive().nullable().optional(),
  tradeWindow: z
    .object({
      initiatorId: z.string().min(1),
      stage: z.enum(["composing", "awaiting-response"]),
      deadlineAt: z.number().positive().nullable(),
      resumeRemainingMs: z.number().nonnegative(),
    })
    .nullable()
    .optional(),
  tradePauseUsed: z.boolean().optional(),
  winnerId: z.string().nullable(),
  log: z
    .array(
      z.object({
        id: z.string(),
        revision: z.number().int().nonnegative(),
        tone: z.enum(["neutral", "good", "bad", "special"]),
        text: z.string(),
      }),
    )
    .max(500),
  createdAt: z.number().positive(),
  updatedAt: z.number().positive(),
  turnStartedAt: z.number().positive().optional(),
});

const channelMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("command"), command: commandSchema }),
  z.object({
    type: z.literal("state"),
    state: gameStateSchema,
    events: z.array(eventSchema).max(100),
  }),
  z.object({ type: z.literal("snapshot-request") }),
  z.object({ type: z.literal("ping"), sentAt: z.number().positive() }),
]);

export const parseChannelMessage = (data: string): ChannelMessage => {
  return channelMessageSchema.parse(JSON.parse(data)) as ChannelMessage;
};
