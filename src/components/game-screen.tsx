"use client";

import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { BOARD, GROUP_COLORS, isOwnable, tilesInGroup } from "@/game/board";
import { CARDS } from "@/game/cards";
import { calculateNetWorth, calculateRent } from "@/game/engine";
import type {
  BoardTile,
  GameCommand,
  GameEvent,
  GameState,
  TradeOffer,
} from "@/game/types";
import type { ActiveSession } from "./game-app";

interface GameScreenProps {
  game: GameState;
  events: GameEvent[];
  session: ActiveSession;
  error: string | null;
  setError(value: string | null): void;
  onLeave(): void;
  onMovementComplete?(revision: number): void;
}

type CommandPayload = {
  [Kind in GameCommand["type"]]: Omit<
    Extract<GameCommand, { type: Kind }>,
    "commandId" | "playerId" | "expectedRevision"
  >;
}[GameCommand["type"]];

type MovementEvent = Extract<GameEvent, { type: "player-moved" }>;

interface MovementJob {
  revision: number;
  movements: MovementEvent[];
  diceRolled: boolean;
  logs: GameState["log"];
  animations: boolean;
  moveDelay: number;
}

interface TradeDraft {
  toId: string;
  offeredCash: number;
  requestedCash: number;
  offeredTileIds: string[];
  requestedTileIds: string[];
}

const REACTIONS = ["😂", "🤝", "💀", "🔥", "КАЛОСТЬ"];

interface ViewSettings {
  boardZoom: number;
  textScale: number;
  sound: boolean;
  volume: number;
  animations: boolean;
  moveDelay: number;
  turnAlert: boolean;
}

const DEFAULT_VIEW_SETTINGS: ViewSettings = {
  boardZoom: 1,
  textScale: 1,
  sound: true,
  volume: 0.7,
  animations: true,
  moveDelay: 150,
  turnAlert: true,
};

const SETTINGS_KEY = "kalost-view-settings";

function getTileStyle(tile: BoardTile): React.CSSProperties {
  const slot =
    tile.index <= 10
      ? tile.index
      : tile.index <= 20
        ? tile.index - 10
        : tile.index <= 30
          ? tile.index - 20
          : tile.index - 30;
  return {
    "--slot": slot,
    "--group": tile.group ? GROUP_COLORS[tile.group] : "transparent",
  } as React.CSSProperties;
}

function BoardCell({
  tile,
  game,
  positions,
  selected,
  movingPlayerId,
  landed,
  onSelect,
  tradeTone,
  tradeHint,
  animateBuildings,
}: {
  tile: BoardTile;
  game: GameState;
  positions: Record<string, number>;
  selected: boolean;
  movingPlayerId: string | null;
  landed: boolean;
  onSelect(): void;
  tradeTone?: "eligible" | "muted" | "offered" | "requested";
  tradeHint?: string;
  animateBuildings: boolean;
}) {
  const side =
    tile.index <= 10
      ? "bottom"
      : tile.index <= 20
        ? "left"
        : tile.index <= 30
          ? "top"
          : "right";
  const asset = game.assets[tile.id];
  const owner = asset?.ownerId
    ? game.players.find((player) => player.id === asset.ownerId)
    : null;
  const playersHere = game.players.filter(
    (player) => !player.bankrupt && positions[player.id] === tile.index,
  );
  const hasMovingToken = playersHere.some(
    (player) => player.id === movingPlayerId,
  );
  return (
    <button
      className={`board-cell board-cell--${side} board-cell--${tile.kind}${selected ? " selected" : ""}${asset?.mortgaged ? " mortgaged" : ""}${owner ? " owned" : ""}${landed ? " landed" : ""}${hasMovingToken ? " has-moving-token" : ""}${tradeTone ? ` trade-${tradeTone}` : ""}`}
      style={
        {
          ...getTileStyle(tile),
          "--owner": owner?.color ?? "transparent",
        } as React.CSSProperties
      }
      title={tradeHint ?? tile.name}
      onClick={onSelect}
    >
      {tile.group && <span className="cell-group" />}
      {landed && <span className="landing-ripple" aria-hidden="true" />}
      <span className="cell-icon">{tile.icon}</span>
      <span className="cell-name">{tile.name}</span>
      {tile.price && <span className="cell-price">{tile.price}К</span>}
      <AnimatePresence initial={false}>
        {asset && asset.buildings > 0 && (
          <motion.span
            key={asset.buildings}
            className={`building-row${asset.buildings === 5 ? " hotel" : ""}`}
            aria-label={`Построек: ${asset.buildings}`}
            initial={
              animateBuildings ? { opacity: 0, y: -8, scale: 0.45 } : false
            }
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={
              animateBuildings
                ? { opacity: 0, y: 7, scale: 0.55 }
                : { opacity: 0 }
            }
          >
            {asset.buildings === 5
              ? "🏢"
              : Array.from({ length: asset.buildings }, (_, index) => (
                  <i key={index}>🏠</i>
                ))}
          </motion.span>
        )}
      </AnimatePresence>
      <span className="tokens-stack">
        {playersHere.map((player) => (
          <motion.span
            transition={
              player.id === movingPlayerId
                ? { duration: 0.2, ease: "easeOut" }
                : { type: "spring", stiffness: 170, damping: 20 }
            }
            className={`board-token${player.id === movingPlayerId ? " moving" : ""}`}
            style={{
              background: player.color,
              zIndex: player.id === movingPlayerId ? 3 : 1,
            }}
            animate={
              player.id === movingPlayerId
                ? { scale: [1, 1.55, 1.12], y: [0, -9, 0] }
                : { scale: 1, y: 0 }
            }
            key={player.id}
          >
            {player.token}
          </motion.span>
        ))}
      </span>
    </button>
  );
}

function OwnershipBands({
  game,
  labelFor,
}: {
  game: GameState;
  labelFor(playerId: string): string;
}) {
  const sides = [
    { name: "bottom", indexes: Array.from({ length: 9 }, (_, i) => i + 1) },
    { name: "left", indexes: Array.from({ length: 9 }, (_, i) => i + 11) },
    { name: "top", indexes: Array.from({ length: 9 }, (_, i) => i + 21) },
    { name: "right", indexes: Array.from({ length: 9 }, (_, i) => i + 31) },
  ] as const;
  const bands = sides.flatMap((side) => {
    const result: Array<{
      side: string;
      start: number;
      length: number;
      ownerId: string;
      mortgaged: boolean;
    }> = [];
    side.indexes.forEach((index, slotIndex) => {
      const asset = game.assets[BOARD[index].id];
      if (!asset?.ownerId) return;
      const previous = result.at(-1);
      if (
        previous?.ownerId === asset.ownerId &&
        previous.mortgaged === asset.mortgaged &&
        previous.start + previous.length === slotIndex + 1
      ) {
        previous.length += 1;
      } else {
        result.push({
          side: side.name,
          start: slotIndex + 1,
          length: 1,
          ownerId: asset.ownerId,
          mortgaged: asset.mortgaged,
        });
      }
    });
    return result;
  });
  return (
    <div className="ownership-bands" aria-label="Владения игроков">
      {bands.map((band) => {
        const owner = game.players.find(
          (player) => player.id === band.ownerId,
        )!;
        return (
          <span
            className={`ownership-band ownership-band--${band.side}${band.mortgaged ? " has-mortgage" : ""}`}
            key={`${band.side}-${band.start}-${band.ownerId}`}
            style={
              {
                "--band-start": band.start,
                "--band-length": band.length,
                "--owner": owner.color,
              } as React.CSSProperties
            }
            title={`Владелец: ${labelFor(owner.id)}`}
          >
            {band.mortgaged && <b>🔒</b>}
            {owner.token} {labelFor(owner.id)}
          </span>
        );
      })}
    </div>
  );
}

function money(value: number) {
  return `${new Intl.NumberFormat("ru-RU").format(value)}К`;
}

const formatTurnTime = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

function useGameSound(enabled: boolean, volume: number) {
  const context = useRef<AudioContext | null>(null);
  return (tone: "roll" | "cash" | "click") => {
    if (!enabled || typeof window === "undefined") return;
    context.current ??= new AudioContext();
    const oscillator = context.current.createOscillator();
    const gain = context.current.createGain();
    oscillator.type = tone === "roll" ? "square" : "sine";
    oscillator.frequency.value =
      tone === "cash" ? 660 : tone === "roll" ? 150 : 330;
    gain.gain.setValueAtTime(0.05 * volume, context.current.currentTime);
    gain.gain.exponentialRampToValueAtTime(
      0.001,
      context.current.currentTime + 0.12,
    );
    oscillator.connect(gain).connect(context.current.destination);
    oscillator.start();
    oscillator.stop(context.current.currentTime + 0.12);
  };
}

export function GameScreen({
  game,
  events,
  session,
  error,
  setError,
  onLeave,
  onMovementComplete,
}: GameScreenProps) {
  const active = game.players[game.activePlayerIndex];
  const reducedMotion = useReducedMotion();
  const auctionActorId =
    game.auction?.bidderIds[game.auction.currentBidderIndex];
  const actorId =
    game.tradeWindow?.stage === "awaiting-response" && game.pendingTrade
      ? game.pendingTrade.toPlayerId
      : game.tradeWindow?.stage === "composing"
        ? game.tradeWindow.initiatorId
        : game.phase === "auction"
          ? auctionActorId
          : game.phase === "debt"
            ? game.pendingDebt?.playerId
            : active.id;
  const actor = game.players.find((player) => player.id === actorId) ?? active;
  const canAct =
    !actor.isBot && (session.local || actor.id === session.selfPlayerId);
  const [selectedTileId, setSelectedTileId] = useState(
    active.position === 0 ? BOARD[1].id : BOARD[active.position].id,
  );
  const [settings, setSettings] = useState<ViewSettings>(DEFAULT_VIEW_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exitConfirm, setExitConfirm] = useState(false);
  const [displayPositions, setDisplayPositions] = useState<
    Record<string, number>
  >(() =>
    Object.fromEntries(
      game.players.map((player) => [player.id, player.position]),
    ),
  );
  const [movingPlayerId, setMovingPlayerId] = useState<string | null>(null);
  const [landedTile, setLandedTile] = useState<number | null>(null);
  const [rolling, setRolling] = useState(false);
  const boardWrap = useRef<HTMLElement>(null);
  const movementRun = useRef(0);
  const animatedRevision = useRef(-1);
  const movementQueue = useRef<MovementJob[]>([]);
  const animationRunning = useRef(false);
  const mounted = useRef(true);
  const latestGame = useRef(game);
  const [visibleLogs, setVisibleLogs] = useState(game.log);
  const [handoffPlayer, setHandoffPlayer] = useState<string | null>(null);
  const [tradeOpen, setTradeOpen] = useState(false);
  const [tradeDraft, setTradeDraft] = useState<TradeDraft | null>(null);
  const [aliases, setAliases] = useState<Record<string, string>>({});
  const [editingAlias, setEditingAlias] = useState<string | null>(null);
  const [reactionsOpen, setReactionsOpen] = useState(false);
  const [bid, setBid] = useState(10);
  const [pending, setPending] = useState(false);
  const [pauseExpired, setPauseExpired] = useState(false);
  const [pauseCycle, setPauseCycle] = useState(0);
  const turnDuration = game.tradeWindow
    ? 60
    : game.phase === "awaiting-roll"
      ? (game.config.turnDurationSeconds ?? 90)
      : 30;
  const timerDeadline =
    game.tradeWindow?.deadlineAt ?? game.decisionDeadlineAt ?? null;
  const [turnSecondsLeft, setTurnSecondsLeft] = useState<number>(turnDuration);
  const timerPaused =
    game.phase === "paused" || game.phase === "finished" || !timerDeadline;
  const timerTone =
    turnSecondsLeft <= 10
      ? "danger"
      : turnSecondsLeft <= 30
        ? "warning"
        : "normal";
  const animationBusy = rolling || movingPlayerId !== null;
  const playSound = useGameSound(settings.sound, settings.volume);
  const turnAudio = useRef<HTMLAudioElement | null>(null);
  const announcedTurn = useRef("");
  const expiredDeadline = useRef<number | null>(null);
  const selectedTile =
    BOARD.find((tile) => tile.id === selectedTileId) ?? BOARD[active.position];
  const selectedAsset = game.assets[selectedTile.id];
  const selectedOwner = selectedAsset?.ownerId
    ? game.players.find((player) => player.id === selectedAsset.ownerId)
    : null;
  const lastCardEvent = [...events]
    .reverse()
    .find((event) => event.type === "card-drawn");
  const lastCard =
    lastCardEvent?.type === "card-drawn" ? CARDS[lastCardEvent.cardId] : null;
  const contextCard = game.phase === "debt" ? null : lastCard;
  const winner = game.winnerId
    ? game.players.find((player) => player.id === game.winnerId)
    : null;
  const tradeOffer = game.pendingTrade;
  const tradeMode = tradeOpen || Boolean(tradeOffer);
  const tradeFromId = tradeOffer?.fromPlayerId ?? active.id;
  const tradeToId = tradeOffer?.toPlayerId ?? tradeDraft?.toId ?? "";

  const displayName = (playerId: string) => {
    const player = game.players.find((candidate) => candidate.id === playerId);
    const alias = aliases[playerId]?.trim();
    return `${player?.name ?? "Игрок"}${alias ? ` (${alias})` : ""}`;
  };

  useEffect(() => {
    boardWrap.current?.scrollIntoView?.({ block: "start" });
  }, []);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(SETTINGS_KEY);
      if (stored) {
        setSettings({
          ...DEFAULT_VIEW_SETTINGS,
          ...(JSON.parse(stored) as Partial<ViewSettings>),
        });
      }
    } catch {
      localStorage.removeItem(SETTINGS_KEY);
    }
  }, []);

  useEffect(() => {
    const key = `${SETTINGS_KEY}:aliases:${game.id}`;
    try {
      setAliases(
        JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, string>,
      );
    } catch {
      localStorage.removeItem(key);
    }
  }, [game.id]);

  const saveAlias = (playerId: string, value: string) => {
    const normalized = value.trim().slice(0, 20);
    setAliases((current) => {
      const next = { ...current };
      if (normalized) next[playerId] = normalized;
      else delete next[playerId];
      localStorage.setItem(
        `${SETTINGS_KEY}:aliases:${game.id}`,
        JSON.stringify(next),
      );
      return next;
    });
    setEditingAlias(null);
  };

  useEffect(() => {
    turnAudio.current ??= new Audio("/audio/your-turn.mp3");
    turnAudio.current.preload = "auto";
    turnAudio.current.volume = settings.volume;
  }, [settings.volume]);

  useEffect(() => {
    const key = `${game.id}:${game.round}:${game.activePlayerIndex}`;
    if (announcedTurn.current === key) return;
    announcedTurn.current = key;
    const isMine =
      !actor.isBot && (session.local || actor.id === session.selfPlayerId);
    if (!isMine || !settings.sound || !settings.turnAlert) return;
    const audio = turnAudio.current;
    if (!audio) return;
    audio.currentTime = 0;
    audio.volume = settings.volume;
    void audio.play().catch(() => undefined);
  }, [
    actor.id,
    actor.isBot,
    game.activePlayerIndex,
    game.id,
    game.round,
    session.local,
    session.selfPlayerId,
    settings.sound,
    settings.turnAlert,
    settings.volume,
  ]);

  const updateSettings = (patch: Partial<ViewSettings>) => {
    setSettings((current) => {
      const next = { ...current, ...patch };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      return next;
    });
  };

  useEffect(() => {
    const turn = events.find((event) => event.type === "turn-changed");
    if (
      session.local &&
      turn?.type === "turn-changed" &&
      !game.players.find((player) => player.id === turn.playerId)?.isBot
    )
      setHandoffPlayer(turn.playerId);
    if (events.some((event) => event.type === "dice-rolled")) playSound("roll");
    else if (events.some((event) => event.type === "cash-changed"))
      playSound("cash");
  }, [events, session.local]); // eslint-disable-line react-hooks/exhaustive-deps

  const runMovementQueue = async () => {
    if (animationRunning.current) return;
    animationRunning.current = true;
    const runId = ++movementRun.current;
    const wait = (milliseconds: number) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds));

    while (mounted.current && movementQueue.current.length) {
      const job = movementQueue.current.shift()!;
      session.transport.reportDiagnostic?.(
        "animation",
        "movement-start",
        {
          movements: job.movements.length,
          diceRolled: job.diceRolled,
          from: job.movements[0]?.from ?? null,
          to: job.movements.at(-1)?.to ?? null,
        },
        job.revision,
      );
      if (job.diceRolled && job.animations) {
        if (job.movements[0]) {
          setMovingPlayerId(job.movements[0].playerId);
          setDisplayPositions((current) => ({
            ...current,
            [job.movements[0].playerId]: job.movements[0].from,
          }));
        }
        setRolling(true);
        await wait(560);
        if (!mounted.current || movementRun.current !== runId) break;
        setRolling(false);
      }

      for (const movement of job.movements) {
        if (!mounted.current || movementRun.current !== runId) break;
        setMovingPlayerId(movement.playerId);
        setLandedTile(null);
        setDisplayPositions((current) => ({
          ...current,
          [movement.playerId]: movement.from,
        }));

        const distance =
          (movement.to - movement.from + BOARD.length) % BOARD.length;
        if (!job.animations || distance === 0) {
          setDisplayPositions((current) => ({
            ...current,
            [movement.playerId]: movement.to,
          }));
        } else {
          for (let step = 1; step <= distance; step += 1) {
            await wait(job.moveDelay);
            if (!mounted.current || movementRun.current !== runId) break;
            setDisplayPositions((current) => ({
              ...current,
              [movement.playerId]: (movement.from + step) % BOARD.length,
            }));
          }
        }

        setSelectedTileId(BOARD[movement.to].id);
        setLandedTile(movement.to);
        await wait(job.animations ? 620 : 50);
      }

      if (!mounted.current || movementRun.current !== runId) break;
      setVisibleLogs(job.logs);
      onMovementComplete?.(job.revision);
      session.transport.reportDiagnostic?.(
        "animation",
        "movement-complete",
        { destination: job.movements.at(-1)?.to ?? null },
        job.revision,
      );
      const current = latestGame.current;
      if (
        job.diceRolled &&
        !current.decisionDeadlineAt &&
        current.phase !== "debt" &&
        session.role !== "guest"
      ) {
        const timerActor = current.players[current.activePlayerIndex];
        void session.transport.sendCommand({
          type: "start-decision-timer",
          commandId: crypto.randomUUID(),
          playerId: timerActor.id,
          expectedRevision: current.revision,
        });
      }

      // A new roll can arrive while the landing highlight is fading.
      if (!movementQueue.current.length) {
        setMovingPlayerId(null);
        await wait(300);
        setLandedTile(null);
      }
    }

    if (mounted.current && movementRun.current === runId) {
      const current = latestGame.current;
      setDisplayPositions(
        Object.fromEntries(
          current.players.map((player) => [player.id, player.position]),
        ),
      );
      setVisibleLogs(current.log);
    }
    animationRunning.current = false;
  };

  useEffect(() => {
    latestGame.current = game;
    if (animatedRevision.current === game.revision) return;
    animatedRevision.current = game.revision;
    const movements = events.filter(
      (event): event is MovementEvent => event.type === "player-moved",
    );
    const diceRolled = events.some((event) => event.type === "dice-rolled");
    if (movements.length || diceRolled) {
      movementQueue.current.push({
        revision: game.revision,
        movements,
        diceRolled,
        logs: game.log,
        animations: settings.animations && !reducedMotion,
        moveDelay: settings.moveDelay,
      });
      void runMovementQueue();
    } else if (!animationRunning.current) {
      setDisplayPositions(
        Object.fromEntries(
          game.players.map((player) => [player.id, player.position]),
        ),
      );
      setVisibleLogs(game.log);
    }
  }, [events, game, reducedMotion, settings.animations, settings.moveDelay]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      movementRun.current += 1;
      movementQueue.current = [];
    };
  }, []);

  useEffect(() => {
    if (game.pendingPurchase) setSelectedTileId(game.pendingPurchase.tileId);
    if (game.auction) {
      setSelectedTileId(game.auction.tileId);
      setBid(
        game.auction.highestBidderId
          ? game.auction.highestBid + 10
          : game.auction.highestBid,
      );
    }
  }, [game.pendingPurchase, game.auction]);

  useEffect(() => {
    if (game.phase !== "debt" || game.pendingDebt?.playerId !== actor.id)
      return;
    if (game.assets[selectedTileId]?.ownerId === actor.id) return;
    const manageable = BOARD.find(
      (tile) =>
        game.assets[tile.id]?.ownerId === actor.id &&
        (!game.assets[tile.id].mortgaged || game.assets[tile.id].buildings > 0),
    );
    if (manageable) setSelectedTileId(manageable.id);
  }, [actor.id, game.assets, game.pendingDebt, game.phase, selectedTileId]);

  useEffect(() => {
    if (game.phase !== "paused" || session.role !== "host") {
      setPauseExpired(false);
      return;
    }
    const timer = setTimeout(() => setPauseExpired(true), 90_000);
    return () => clearTimeout(timer);
  }, [game.phase, game.revision, pauseCycle, session.role]);

  useEffect(() => {
    if (timerPaused) return;
    const update = () =>
      setTurnSecondsLeft(
        Math.max(0, Math.ceil((timerDeadline - Date.now()) / 1000)),
      );
    update();
    const timer = window.setInterval(update, 250);
    return () => window.clearInterval(timer);
  }, [actor.id, timerDeadline, timerPaused]);

  useEffect(() => {
    if (
      timerPaused ||
      turnSecondsLeft > 0 ||
      !timerDeadline ||
      expiredDeadline.current === timerDeadline ||
      session.role === "guest"
    )
      return;
    expiredDeadline.current = timerDeadline;
    void session.transport.sendCommand({
      type: "expire-decision",
      commandId: crypto.randomUUID(),
      playerId: actor.id,
      expectedRevision: game.revision,
    });
  }, [
    actor.id,
    game.revision,
    session.role,
    session.transport,
    timerDeadline,
    timerPaused,
    turnSecondsLeft,
  ]);

  useEffect(() => {
    if (!game.tradeWindow) {
      setTradeOpen(false);
      setTradeDraft(null);
    }
  }, [game.tradeWindow]);

  useEffect(() => {
    if (
      game.phase !== "awaiting-roll" ||
      game.decisionDeadlineAt !== undefined ||
      session.role === "guest"
    )
      return;
    void session.transport.sendCommand({
      type: "start-decision-timer",
      commandId: crypto.randomUUID(),
      playerId: active.id,
      expectedRevision: game.revision,
    });
  }, [
    active.id,
    game.decisionDeadlineAt,
    game.phase,
    game.revision,
    session.role,
    session.transport,
  ]);

  const send = async (payload: CommandPayload, playerId = actor.id) => {
    setPending(true);
    setError(null);
    try {
      await session.transport.sendCommand({
        ...payload,
        commandId: crypto.randomUUID(),
        playerId,
        expectedRevision: game.revision,
      } as GameCommand);
      playSound("click");
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Команда не прошла.");
      return false;
    } finally {
      setPending(false);
    }
  };

  const rollAgain = async () => {
    setPending(true);
    setError(null);
    try {
      await session.transport.sendCommand({
        type: "end-turn",
        commandId: crypto.randomUUID(),
        playerId: actor.id,
        expectedRevision: game.revision,
      });
      await session.transport.sendCommand({
        type: "roll",
        commandId: crypto.randomUUID(),
        playerId: actor.id,
        expectedRevision: game.revision + 1,
      });
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Повторный бросок не прошёл.",
      );
    } finally {
      setPending(false);
    }
  };

  const reaction = (value: string) => {
    const playerId = session.local ? active.id : session.selfPlayerId;
    void send({ type: "send-reaction", reaction: value }, playerId);
    setReactionsOpen(false);
  };

  const startTrade = async () => {
    if (!(await send({ type: "begin-trade" }, active.id))) return;
    const firstOpponent = game.players.find(
      (player) => !player.bankrupt && player.id !== active.id,
    );
    setTradeDraft({
      toId: firstOpponent?.id ?? "",
      offeredCash: 0,
      requestedCash: 0,
      offeredTileIds: [],
      requestedTileIds: [],
    });
    setTradeOpen(true);
  };

  const tradeable = (tile: BoardTile) => {
    const asset = game.assets[tile.id];
    if (!asset?.ownerId || ![tradeFromId, tradeToId].includes(asset.ownerId))
      return false;
    return !(
      tile.group &&
      tilesInGroup(tile.group).some(
        (member) => game.assets[member.id].buildings > 0,
      )
    );
  };

  const tradeToneFor = (
    tile: BoardTile,
  ): "eligible" | "muted" | "offered" | "requested" | undefined => {
    if (!tradeMode) return undefined;
    const offeredIds =
      tradeOffer?.offeredTileIds ?? tradeDraft?.offeredTileIds ?? [];
    const requestedIds =
      tradeOffer?.requestedTileIds ?? tradeDraft?.requestedTileIds ?? [];
    if (offeredIds.includes(tile.id)) return "offered";
    if (requestedIds.includes(tile.id)) return "requested";
    return tradeable(tile) ? "eligible" : "muted";
  };

  const tradeHintFor = (tile: BoardTile) => {
    if (!tradeMode) return undefined;
    const asset = game.assets[tile.id];
    if (
      asset?.ownerId &&
      [tradeFromId, tradeToId].includes(asset.ownerId) &&
      !tradeable(tile)
    )
      return "Сначала продайте постройки всей цветовой группы";
    return undefined;
  };

  const selectTradeTile = (tile: BoardTile) => {
    if (!tradeOpen || !tradeDraft || !tradeable(tile)) return;
    const ownerId = game.assets[tile.id].ownerId;
    const key = ownerId === tradeFromId ? "offeredTileIds" : "requestedTileIds";
    setTradeDraft((current) => {
      if (!current) return current;
      const values = current[key];
      return {
        ...current,
        [key]: values.includes(tile.id)
          ? values.filter((id) => id !== tile.id)
          : [...values, tile.id],
      };
    });
  };

  const ownAssets = Object.entries(game.assets)
    .filter(([, asset]) => asset.ownerId === actor.id)
    .map(([tileId]) => BOARD.find((tile) => tile.id === tileId)!);

  return (
    <main
      className="game-shell"
      data-animations={settings.animations ? "on" : "off"}
      style={
        {
          "--board-zoom": settings.boardZoom,
          "--text-scale": settings.textScale,
        } as React.CSSProperties
      }
    >
      <aside className="players-rail">
        <div className="rail-top-actions">
          <button
            className="mini-brand"
            onClick={() => setExitConfirm(true)}
            aria-label="Вернуться в меню"
          >
            B1
          </button>
          <button
            className="settings-button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Открыть настройки"
            title="Настройки"
          >
            ⚙
          </button>
        </div>
        <div className="round-pill">
          Раунд <strong>{game.round}</strong>
          {game.config.mode === "quick" && (
            <span>/{game.config.roundLimit}</span>
          )}
        </div>
        <div
          className="random-mode-hint"
          title="Режим кубиков выбран перед началом партии"
        >
          {game.config.randomMode === "balanced"
            ? "⚖️ Щадящие кубики"
            : "🎲 Классические кубики"}
        </div>
        <div className="player-list">
          {game.players.map((player) => (
            <article
              className={`player-card ${player.id === actor.id ? "current" : ""} ${player.bankrupt ? "bankrupt" : ""}${tradeOpen && player.id !== active.id && !player.bankrupt ? " trade-opponent-option" : ""}${tradeOpen && player.id === tradeToId ? " trade-opponent-selected" : ""}`}
              key={player.id}
              style={{ "--player": player.color } as React.CSSProperties}
              onClick={() => {
                if (!tradeOpen || player.id === active.id || player.bankrupt)
                  return;
                setTradeDraft((current) =>
                  current
                    ? {
                        ...current,
                        toId: player.id,
                        requestedTileIds: [],
                        requestedCash: 0,
                      }
                    : current,
                );
              }}
            >
              <div className="player-avatar">{player.token}</div>
              <div>
                <strong>
                  {displayName(player.id)}
                  {player.isBot ? " · Бот" : ""}
                </strong>
                <span>
                  {money(player.cash)} ·{" "}
                  {money(calculateNetWorth(game, player.id))}
                </span>
              </div>
              {player.id === actor.id && (
                <>
                  <small>{game.phase === "auction" ? "СТАВКА" : "ХОДИТ"}</small>
                  {!timerPaused && (
                    <time
                      className={`player-turn-time ${timerTone}`}
                      dateTime={`PT${turnSecondsLeft}S`}
                    >
                      {formatTurnTime(turnSecondsLeft)}
                    </time>
                  )}
                </>
              )}
              {!player.connected && (
                <i className="offline-dot" title="Нет связи" />
              )}
              {(session.local || player.id !== session.selfPlayerId) && (
                <button
                  className="alias-button"
                  aria-label={`Задать псевдоним игроку ${player.name}`}
                  title="Мой псевдоним для игрока"
                  onClick={(event) => {
                    event.stopPropagation();
                    setEditingAlias(player.id);
                  }}
                >
                  ✎
                </button>
              )}
              {editingAlias === player.id && (
                <form
                  className="alias-editor"
                  onClick={(event) => event.stopPropagation()}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    saveAlias(player.id, String(data.get("alias") ?? ""));
                  }}
                >
                  <input
                    name="alias"
                    maxLength={20}
                    defaultValue={aliases[player.id] ?? ""}
                    aria-label={`Псевдоним для ${player.name}`}
                    autoFocus
                  />
                  <button type="submit">✓</button>
                </form>
              )}
            </article>
          ))}
        </div>
        <div className="owned-mini-list">
          <span>Активы {actor.name}</span>
          {ownAssets.length ? (
            ownAssets.map((tile) => (
              <button
                key={tile.id}
                onClick={() => setSelectedTileId(tile.id)}
                style={{
                  borderColor: tile.group
                    ? GROUP_COLORS[tile.group]
                    : actor.color,
                }}
              >
                {tile.icon} {tile.name}
              </button>
            ))
          ) : (
            <small>Пока только уверенность.</small>
          )}
        </div>
        <div className="connection">
          <i
            className={session.local ? "" : session.transport.connectionState}
          />{" "}
          {session.local
            ? "Локальная игра"
            : `${session.role === "host" ? "P2P-хост" : "P2P-гость"} · ${session.roomId}`}
        </div>
      </aside>

      <section ref={boardWrap} className="board-wrap">
        <div className="board-viewport">
          <div
            className={`board${movingPlayerId ? " following-token" : ""}${tradeMode ? " trade-mode" : ""}`}
            aria-label="Игровое поле"
          >
            {BOARD.map((tile) => (
              <BoardCell
                key={tile.id}
                tile={tile}
                game={game}
                positions={displayPositions}
                selected={tile.id === selectedTile.id}
                movingPlayerId={movingPlayerId}
                landed={tile.index === landedTile}
                onSelect={() => {
                  if (tradeMode) selectTradeTile(tile);
                  else setSelectedTileId(tile.id);
                }}
                tradeTone={tradeToneFor(tile)}
                tradeHint={tradeHintFor(tile)}
                animateBuildings={settings.animations && !reducedMotion}
              />
            ))}
            <OwnershipBands game={game} labelFor={displayName} />
            <div className="board-center">
              <div className="center-brand">
                <span>BETTER ONE</span>
                <strong>MONOPOLY</strong>
                <em>
                  {game.config.mode === "quick"
                    ? "быстрый замес"
                    : "до последнего"}
                </em>
              </div>
              <div className="event-log" aria-live="polite">
                <div className="event-log-heading">
                  <strong>Что произошло</strong>
                  <span>новое сверху</span>
                </div>
                {visibleLogs
                  .slice(-6)
                  .reverse()
                  .map((entry, index) => (
                    <motion.p
                      initial={{ opacity: 0, x: -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      className={`${entry.tone}${index === 0 ? " latest" : ""}`}
                      key={entry.id}
                    >
                      <b>
                        {index === 0
                          ? "Сейчас"
                          : index === 1
                            ? "До этого"
                            : "Ранее"}
                      </b>
                      {entry.text}
                    </motion.p>
                  ))}
              </div>
              <div
                className="dice-area"
                aria-label={
                  game.lastDice
                    ? `Выпало ${game.lastDice[0]} и ${game.lastDice[1]}`
                    : "Кубики ещё не брошены"
                }
              >
                {(game.lastDice ?? ["?", "?"]).map((value, index) => (
                  <motion.span
                    key={`die-${index}`}
                    initial={{
                      rotate: index ? 140 : -140,
                      scale: 0.45,
                      y: -30,
                    }}
                    animate={
                      rolling && settings.animations
                        ? {
                            rotate: index
                              ? [0, 130, 310, 360]
                              : [0, -150, -320, -360],
                            scale: [1, 1.25, 0.85, 1.08],
                            y: [0, -28, 8, 0],
                          }
                        : { rotate: 0, scale: 1, y: 0 }
                    }
                    transition={{
                      ...(rolling
                        ? {
                            duration: 0.55,
                            ease: "easeInOut" as const,
                            times: [0, 0.34, 0.72, 1],
                          }
                        : {
                            type: "spring" as const,
                            stiffness: 240,
                            damping: 18,
                          }),
                    }}
                    className={`die die-${index + 1}${rolling ? " rolling" : ""}`}
                  >
                    {value}
                  </motion.span>
                ))}
              </div>
            </div>
            <AnimatePresence>
              {events
                .filter((event) => event.type === "reaction")
                .map(
                  (event) =>
                    event.type === "reaction" && (
                      <motion.div
                        key={`${game.revision}-${event.playerId}`}
                        className="reaction-pop"
                        initial={{ opacity: 0, y: 20, scale: 0.7 }}
                        animate={{ opacity: 1, y: -30, scale: 1 }}
                        exit={{ opacity: 0, y: -70 }}
                      >
                        {event.reaction}
                      </motion.div>
                    ),
                )}
            </AnimatePresence>
          </div>
        </div>

        <div className="action-bar">
          {!timerPaused && (
            <div
              className={`turn-timer ${timerTone}`}
              role="timer"
              aria-label={`На ход осталось ${turnSecondsLeft} секунд`}
              style={
                {
                  "--turn-progress": `${(turnSecondsLeft / turnDuration) * 360}deg`,
                } as React.CSSProperties
              }
            >
              <time dateTime={`PT${turnSecondsLeft}S`}>
                {formatTurnTime(turnSecondsLeft)}
              </time>
              <span>{turnSecondsLeft > 0 ? "на ход" : "время"}</span>
            </div>
          )}
          <div className="reaction-wrap">
            <button
              className="reaction-button"
              aria-label="Отправить реакцию"
              onClick={() => setReactionsOpen((value) => !value)}
            >
              😎
            </button>
            {reactionsOpen && (
              <div className="reaction-menu">
                {REACTIONS.map((item) => (
                  <button key={item} onClick={() => reaction(item)}>
                    {item}
                  </button>
                ))}
              </div>
            )}
          </div>
          {game.phase === "awaiting-roll" && (
            <>
              {actor.jailTurns > 0 && (
                <button
                  className="tool-button"
                  disabled={!canAct || pending || actor.cash < 50}
                  onClick={() => void send({ type: "pay-jail" })}
                >
                  Выйти из бана за 50К
                </button>
              )}
              <button
                className="roll-button"
                disabled={!canAct || pending || animationBusy}
                onClick={() => void send({ type: "roll" })}
              >
                {canAct ? "Бросить кубики" : `Ходит ${actor.name}`}{" "}
                <span>↗</span>
              </button>
            </>
          )}
          {game.phase === "awaiting-purchase" && (
            <>
              <button
                className="roll-button buy-action"
                disabled={!canAct || pending || animationBusy}
                onClick={() => void send({ type: "buy" })}
              >
                Купить за {selectedTile.price}К
              </button>
              <button
                className="tool-button"
                disabled={!canAct || pending || animationBusy}
                onClick={() => void send({ type: "decline-purchase" })}
              >
                На аукцион
              </button>
            </>
          )}
          {game.phase === "auction" && (
            <>
              <label className="bid-field">
                <input
                  type="number"
                  min={
                    game.auction!.highestBidderId
                      ? game.auction!.highestBid + 1
                      : game.auction!.highestBid
                  }
                  max={actor.cash}
                  value={bid}
                  onChange={(event) => setBid(Number(event.target.value))}
                />
                <span>К</span>
              </label>
              <button
                className="roll-button"
                disabled={!canAct || pending || animationBusy}
                onClick={() => void send({ type: "place-bid", amount: bid })}
              >
                Поставить
              </button>
              <button
                className="tool-button"
                disabled={!canAct || pending || animationBusy}
                onClick={() => void send({ type: "pass-auction" })}
              >
                Пас
              </button>
            </>
          )}
          {game.phase === "debt" && (
            <button
              className="danger-button"
              disabled={!canAct || pending || animationBusy}
              onClick={() => void send({ type: "declare-bankruptcy" })}
            >
              Объявить банкротство
            </button>
          )}
          {game.phase === "awaiting-end" && (
            <button
              className="roll-button"
              disabled={!canAct || pending || animationBusy}
              onClick={() =>
                void (game.extraRoll ? rollAgain() : send({ type: "end-turn" }))
              }
            >
              {game.extraRoll ? "Бросить ещё раз" : "Завершить ход"}{" "}
              <span>→</span>
            </button>
          )}
          {game.phase === "paused" && !pauseExpired && (
            <span className="pause-message">
              {session.role === "host"
                ? `Ждём игроков: ${
                    game.players
                      .filter((player) => !player.bankrupt && !player.connected)
                      .map((player) => player.name)
                      .join(", ") || "восстанавливаем соединения"
                  }…`
                : "Восстанавливаем связь с хостом…"}
            </span>
          )}
          {game.phase === "paused" &&
            pauseExpired &&
            session.role === "host" && (
              <>
                <button
                  className="roll-button"
                  onClick={() => {
                    session.transport.extendReconnectWait?.();
                    setPauseExpired(false);
                    setPauseCycle((value) => value + 1);
                  }}
                >
                  Ждать ещё 90 секунд
                </button>
                <button
                  className="danger-button"
                  onClick={() =>
                    void session.transport.finishDisconnectedGame?.()
                  }
                >
                  Завершить партию
                </button>
              </>
            )}
          {(["awaiting-roll", "awaiting-end"] as string[]).includes(
            game.phase,
          ) && (
            <button
              className="tool-button"
              disabled={!canAct || game.tradePauseUsed || tradeMode}
              onClick={() => void startTrade()}
            >
              Сделка
            </button>
          )}
        </div>
        {error && (
          <div className="game-error" role="alert">
            {error}
            <button onClick={() => setError(null)}>×</button>
          </div>
        )}
      </section>

      <ContextPanel
        game={game}
        tile={selectedTile}
        asset={selectedAsset}
        ownerName={selectedOwner?.name}
        actorId={actor.id}
        canAct={canAct}
        card={contextCard}
        onCommand={(payload) => void send(payload)}
      />

      <AnimatePresence>
        {handoffPlayer && (
          <motion.div
            className="handoff-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <motion.div
              initial={{ y: 24, scale: 0.96 }}
              animate={{ y: 0, scale: 1 }}
            >
              <span>
                {
                  game.players.find((player) => player.id === handoffPlayer)
                    ?.token
                }
              </span>
              <p>Передайте ход игроку</p>
              <h2>
                {
                  game.players.find((player) => player.id === handoffPlayer)
                    ?.name
                }
              </h2>
              <button
                className="primary-button"
                onClick={() => setHandoffPlayer(null)}
              >
                Я на месте
              </button>
            </motion.div>
          </motion.div>
        )}
        {tradeOpen && tradeDraft && (
          <TradeDock
            game={game}
            fromPlayerId={active.id}
            draft={tradeDraft}
            secondsLeft={turnSecondsLeft}
            onChange={setTradeDraft}
            onClose={() => void send({ type: "cancel-trade" }, active.id)}
            onSubmit={(offer) => {
              void send({ type: "propose-trade", offer }, active.id);
              setTradeOpen(false);
            }}
          />
        )}
        {game.pendingTrade &&
          !game.players.find(
            (player) => player.id === game.pendingTrade?.toPlayerId,
          )?.isBot &&
          (session.local ||
            game.pendingTrade.toPlayerId === session.selfPlayerId) && (
            <TradeResponse
              game={game}
              offer={game.pendingTrade}
              secondsLeft={turnSecondsLeft}
              onRespond={(accept) =>
                void send(
                  { type: "respond-trade", accept },
                  game.pendingTrade!.toPlayerId,
                )
              }
            />
          )}
        {winner && (
          <motion.div
            className="winner-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
          >
            <motion.div
              initial={{ rotate: -4, scale: 0.7 }}
              animate={{ rotate: 0, scale: 1 }}
            >
              <span>🏆</span>
              <p>Главный капиталист</p>
              <h2>{winner.name}</h2>
              <strong>{money(calculateNetWorth(game, winner.id))}</strong>
              <button className="primary-button" onClick={onLeave}>
                В меню
              </button>
            </motion.div>
          </motion.div>
        )}
        {settingsOpen && (
          <SettingsPanel
            settings={settings}
            onChange={updateSettings}
            onClose={() => setSettingsOpen(false)}
          />
        )}
        {exitConfirm && (
          <ExitConfirmation
            online={!session.local}
            onCancel={() => setExitConfirm(false)}
            onConfirm={onLeave}
          />
        )}
      </AnimatePresence>
    </main>
  );
}

function SettingsPanel({
  settings,
  onChange,
  onClose,
}: {
  settings: ViewSettings;
  onChange(patch: Partial<ViewSettings>): void;
  onClose(): void;
}) {
  return (
    <motion.div
      className="settings-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={onClose}
    >
      <motion.aside
        className="settings-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        initial={{ x: 60, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={{ x: 60, opacity: 0 }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="settings-heading">
          <div>
            <span>Комфорт за столом</span>
            <h2 id="settings-title">Настройки</h2>
          </div>
          <button onClick={onClose} aria-label="Закрыть настройки">
            ×
          </button>
        </div>

        <section className="settings-section">
          <h3>Изображение</h3>
          <label className="range-setting">
            <span>
              <b>Масштаб поля</b>
              <output>{Math.round(settings.boardZoom * 100)}%</output>
            </span>
            <input
              type="range"
              min="85"
              max="135"
              step="5"
              value={settings.boardZoom * 100}
              onChange={(event) =>
                onChange({ boardZoom: Number(event.target.value) / 100 })
              }
            />
            <small>При увеличении поле можно прокручивать.</small>
          </label>
          <label className="range-setting">
            <span>
              <b>Размер текста</b>
              <output>{Math.round(settings.textScale * 100)}%</output>
            </span>
            <input
              type="range"
              min="90"
              max="140"
              step="5"
              value={settings.textScale * 100}
              onChange={(event) =>
                onChange({ textScale: Number(event.target.value) / 100 })
              }
            />
          </label>
        </section>

        <section className="settings-section">
          <h3>Движение</h3>
          <button
            className={`toggle-setting${settings.animations ? " active" : ""}`}
            role="switch"
            aria-checked={settings.animations}
            onClick={() => onChange({ animations: !settings.animations })}
          >
            <span>
              <b>Анимации</b>
              <small>Прыжки фишек, рябь и бросок</small>
            </span>
            <i />
          </button>
          <label className="range-setting">
            <span>
              <b>Скорость фишки</b>
              <output>
                {settings.moveDelay <= 100
                  ? "быстро"
                  : settings.moveDelay >= 210
                    ? "спокойно"
                    : "обычно"}
              </output>
            </span>
            <input
              type="range"
              min="70"
              max="240"
              step="10"
              value={settings.moveDelay}
              disabled={!settings.animations}
              onChange={(event) =>
                onChange({ moveDelay: Number(event.target.value) })
              }
            />
          </label>
        </section>

        <section className="settings-section">
          <h3>Звук</h3>
          <button
            className={`toggle-setting${settings.sound ? " active" : ""}`}
            role="switch"
            aria-checked={settings.sound}
            onClick={() => onChange({ sound: !settings.sound })}
          >
            <span>
              <b>{settings.sound ? "Звук включён" : "Звук выключен"}</b>
              <small>Кубики, деньги и действия</small>
            </span>
            <i />
          </button>
          <button
            className={`toggle-setting${settings.turnAlert ? " active" : ""}`}
            role="switch"
            aria-checked={settings.turnAlert}
            disabled={!settings.sound}
            onClick={() => onChange({ turnAlert: !settings.turnAlert })}
          >
            <span>
              <b>Оповещение «Ваш ход»</b>
              <small>Голосовой сигнал при передаче хода</small>
            </span>
            <i />
          </button>
          <label className="range-setting">
            <span>
              <b>Громкость</b>
              <output>{Math.round(settings.volume * 100)}%</output>
            </span>
            <input
              type="range"
              min="10"
              max="100"
              step="5"
              value={settings.volume * 100}
              disabled={!settings.sound}
              onChange={(event) =>
                onChange({ volume: Number(event.target.value) / 100 })
              }
            />
          </label>
        </section>

        <button
          className="settings-reset"
          onClick={() => onChange(DEFAULT_VIEW_SETTINGS)}
        >
          Сбросить настройки
        </button>
      </motion.aside>
    </motion.div>
  );
}

function ExitConfirmation({
  online,
  onCancel,
  onConfirm,
}: {
  online: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  return (
    <motion.div
      className="dialog-backdrop exit-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={onCancel}
    >
      <motion.section
        className="exit-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="exit-title"
        initial={{ y: 20, scale: 0.96 }}
        animate={{ y: 0, scale: 1 }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="exit-icon">🚪</div>
        <span>Не потеряйте темп</span>
        <h2 id="exit-title">Выйти в меню?</h2>
        <p>
          {online
            ? "Вы покинете P2P-комнату. На этом устройстве можно будет попробовать вернуться по той же ссылке."
            : "Партия сохранена автоматически — её можно продолжить из главного меню."}
        </p>
        <div className="exit-actions">
          <button className="secondary-button" onClick={onCancel}>
            Остаться
          </button>
          <button className="danger-button" onClick={onConfirm}>
            Выйти в меню
          </button>
        </div>
      </motion.section>
    </motion.div>
  );
}

function ContextPanel({
  game,
  tile,
  asset,
  ownerName,
  actorId,
  canAct,
  card,
  onCommand,
}: {
  game: GameState;
  tile: BoardTile;
  asset?: GameState["assets"][string];
  ownerName?: string;
  actorId: string;
  canAct: boolean;
  card: (typeof CARDS)[string] | null;
  onCommand(payload: CommandPayload): void;
}) {
  const actor = game.players.find((player) => player.id === actorId)!;
  const canManage = canAct && asset?.ownerId === actorId;
  const rent = calculateRent(game, tile.id);
  const instruction =
    game.phase === "awaiting-roll"
      ? "Бросьте кубики"
      : game.phase === "awaiting-purchase"
        ? "Купите улицу или отправьте её на аукцион"
        : game.phase === "auction"
          ? "Сделайте ставку или выйдите из аукциона"
          : game.phase === "debt"
            ? "Продайте постройки или заложите активы"
            : game.phase === "awaiting-end"
              ? game.extraRoll
                ? "Дубль — бросьте кубики ещё раз"
                : "Завершите ход, когда будете готовы"
              : game.phase === "paused"
                ? "Ждём восстановления соединения"
                : "Партия завершена";
  return (
    <aside className="context-panel">
      <div className="turn-heading">
        <span>
          {game.phase === "auction" ? "Аукцион: решает" : "Сейчас ходит"}
        </span>
        <strong>
          {actor.token} {actor.name}
        </strong>
      </div>
      <div className={`turn-guidance${canAct ? " yours" : ""}`}>
        <span>
          {canAct ? "Ваше действие" : `Действие игрока ${actor.name}`}
        </span>
        <strong>{instruction}</strong>
      </div>
      {card ? (
        <div className="drawn-card">
          <span>КАРТОЧКА</span>
          <div>
            {card.effect.kind === "cash" && card.effect.amount > 0
              ? "💰"
              : "🎭"}
          </div>
          <h2>{card.title}</h2>
          <p>{card.text}</p>
        </div>
      ) : (
        <>
          <div className="context-illustration">{tile.icon}</div>
          {tile.group && (
            <i
              className="property-color"
              style={{ background: GROUP_COLORS[tile.group] }}
            />
          )}
          <h2>{tile.name}</h2>
          <p>
            {isOwnable(tile)
              ? ownerName
                ? `Владелец: ${ownerName}. ${asset?.mortgaged ? "Актив заложен и не приносит аренду." : `Текущая аренда: ${money(rent ?? 0)}.`}`
                : `Свободный актив за ${money(tile.price ?? 0)}. Залоговая стоимость — ${money(tile.mortgage ?? 0)}.`
              : (tile.subtitle ??
                "Город сам разберётся, что произойдёт дальше.")}
          </p>
          {asset && (
            <div className="asset-stats">
              <span>
                Улучшения{" "}
                <b>
                  {asset.buildings === 5
                    ? "Штаб-квартира"
                    : `${asset.buildings}/4`}
                </b>
              </span>
              <span>
                Капитал{" "}
                <b>
                  {money((asset.mortgaged ? tile.mortgage : tile.price) ?? 0)}
                </b>
              </span>
              {tile.kind === "property" && tile.houseCost && (
                <span>
                  Цена домика <b>🏠 {money(tile.houseCost)}</b>
                </span>
              )}
            </div>
          )}
          {canManage && tile.kind === "property" && (
            <div className="manage-grid">
              <button
                disabled={
                  asset.buildings >= 5 ||
                  actor.cash < (tile.houseCost ?? 0) ||
                  game.phase === "debt"
                }
                onClick={() => onCommand({ type: "build", tileId: tile.id })}
              >
                ＋ Домик за {money(tile.houseCost ?? 0)}
              </button>
              <button
                disabled={asset.buildings <= 0}
                onClick={() =>
                  onCommand({ type: "sell-building", tileId: tile.id })
                }
              >
                − Продать
              </button>
            </div>
          )}
          {canManage && (
            <button
              className="mortgage-button"
              disabled={
                asset.buildings > 0 ||
                (tile.group
                  ? tilesInGroup(tile.group).some(
                      (member) => game.assets[member.id].buildings > 0,
                    )
                  : false)
              }
              onClick={() =>
                onCommand({
                  type: asset.mortgaged ? "unmortgage" : "mortgage",
                  tileId: tile.id,
                })
              }
            >
              {asset.mortgaged
                ? `Выкупить за ${money(Math.ceil((tile.mortgage ?? 0) * 1.1))}`
                : `Заложить за ${money(tile.mortgage ?? 0)}`}
            </button>
          )}
        </>
      )}
      {game.phase === "debt" && game.pendingDebt?.playerId === actorId && (
        <div className="debt-card">
          <strong>Нужно закрыть долг</strong>
          <span>Баланс: {money(actor.cash)}</span>
          <p>
            Продавайте постройки или закладывайте активы. Если вариантов нет —
            объявите банкротство.
          </p>
        </div>
      )}
    </aside>
  );
}

function TradeDock({
  game,
  fromPlayerId,
  draft,
  secondsLeft,
  onChange,
  onClose,
  onSubmit,
}: {
  game: GameState;
  fromPlayerId: string;
  draft: TradeDraft;
  secondsLeft: number;
  onChange(draft: TradeDraft): void;
  onClose(): void;
  onSubmit(offer: TradeOffer): void;
}) {
  const from = game.players.find((player) => player.id === fromPlayerId)!;
  const to = game.players.find((player) => player.id === draft.toId);
  const tileNames = (ids: string[]) =>
    ids
      .map((id) => BOARD.find((tile) => tile.id === id)?.name)
      .filter(Boolean)
      .join(", ") || "клетки не выбраны";
  return (
    <motion.section
      className="trade-dock"
      initial={{ y: 30, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      exit={{ y: 30, opacity: 0 }}
      aria-label="Собрать сделку"
    >
      <div className="trade-dock-heading">
        <div>
          <span>Сделка · {secondsLeft} сек</span>
          <h2>Выберите игрока слева и улицы на поле</h2>
        </div>
        <button onClick={onClose} aria-label="Закрыть сделку">
          ×
        </button>
      </div>
      <div className="trade-dock-columns">
        <div className="trade-give">
          <b>
            {from.token} {from.name} отдаёт
          </b>
          <small>{tileNames(draft.offeredTileIds)}</small>
          <label className="cash-input">
            Деньги
            <input
              type="number"
              min={0}
              max={from.cash}
              value={draft.offeredCash}
              onChange={(event) =>
                onChange({
                  ...draft,
                  offeredCash: Math.min(
                    from.cash,
                    Math.max(0, Number(event.target.value)),
                  ),
                })
              }
            />{" "}
            К
          </label>
        </div>
        <span className="trade-arrow">⇄</span>
        <div className="trade-take">
          <b>{to ? `${to.token} ${to.name} отдаёт` : "Выберите игрока"}</b>
          <small>{tileNames(draft.requestedTileIds)}</small>
          <label className="cash-input">
            Деньги
            <input
              type="number"
              min={0}
              max={to?.cash ?? 0}
              value={draft.requestedCash}
              onChange={(event) =>
                onChange({
                  ...draft,
                  requestedCash: Math.min(
                    to?.cash ?? 0,
                    Math.max(0, Number(event.target.value)),
                  ),
                })
              }
            />{" "}
            К
          </label>
        </div>
        <button
          className="trade-submit"
          disabled={
            !draft.toId ||
            (!draft.offeredCash &&
              !draft.requestedCash &&
              !draft.offeredTileIds.length &&
              !draft.requestedTileIds.length)
          }
          onClick={() =>
            onSubmit({
              id: crypto.randomUUID(),
              fromPlayerId,
              toPlayerId: draft.toId,
              offeredCash: draft.offeredCash,
              requestedCash: draft.requestedCash,
              offeredTileIds: draft.offeredTileIds,
              requestedTileIds: draft.requestedTileIds,
            })
          }
        >
          Предложить
        </button>
      </div>
    </motion.section>
  );
}

function TradeResponse({
  game,
  offer,
  secondsLeft,
  onRespond,
}: {
  game: GameState;
  offer: TradeOffer;
  secondsLeft: number;
  onRespond(accept: boolean): void;
}) {
  const from = game.players.find((player) => player.id === offer.fromPlayerId)!;
  const tileNames = (ids: string[]) =>
    ids
      .map((id) => BOARD.find((tile) => tile.id === id)?.name)
      .filter(Boolean)
      .join(", ") || "без активов";
  return (
    <motion.section
      className="trade-response"
      initial={{ y: 30, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
    >
      <span>
        Предложение от {from.name} · {secondsLeft} сек
      </span>
      <h2>Меняемся?</h2>
      <div>
        <p>
          Вы получаете:{" "}
          <b>
            {money(offer.offeredCash)}, {tileNames(offer.offeredTileIds)}
          </b>
        </p>
        <p>
          Вы отдаёте:{" "}
          <b>
            {money(offer.requestedCash)}, {tileNames(offer.requestedTileIds)}
          </b>
        </p>
      </div>
      <div className="response-actions">
        <button onClick={() => onRespond(false)}>Не-а</button>
        <button onClick={() => onRespond(true)}>По рукам</button>
      </div>
    </motion.section>
  );
}
