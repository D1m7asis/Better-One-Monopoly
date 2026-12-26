"use client";

import { useCallback, useEffect, useState } from "react";
import { createGame } from "@/game/engine";
import { botActorId, chooseBotAction } from "@/game/bot";
import { saveGame } from "@/game/persistence";
import { LocalTransport } from "@/network/local-transport";
import {
  GuestP2PTransport,
  HostP2PTransport,
  type RoomCredentials,
  type PublicPeer,
} from "@/network/webrtc-transport";
import type {
  GameConfig,
  GameCommand,
  GameEvent,
  GameState,
  PlayerSetup,
  Transport,
} from "@/game/types";
import { GameLobby } from "./game-lobby";
import { GameScreen } from "./game-screen";

const WEB_TOKENS = ["🐸", "🦆", "🛵", "🦝", "🦊", "🐙"];
const WEB_COLORS = [
  "#fe5d73",
  "#58b9ff",
  "#d8ff3e",
  "#b789ff",
  "#ffad5a",
  "#66e0c2",
];

export interface ActiveSession {
  transport: Transport;
  selfPlayerId: string;
  local: boolean;
  role: "local" | "host" | "guest";
  roomId?: string;
  credentials?: RoomCredentials;
}

export function GameApp() {
  const [session, setSession] = useState<ActiveSession | null>(null);
  const [game, setGame] = useState<GameState | null>(null);
  const [events, setEvents] = useState<GameEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [visualPendingRevision, setVisualPendingRevision] = useState<
    number | null
  >(null);

  useEffect(() => {
    if (!session) return;
    const unsubscribe = session.transport.subscribe((nextGame, nextEvents) => {
      if (
        nextEvents.some(
          (event) =>
            event.type === "dice-rolled" || event.type === "player-moved",
        )
      )
        setVisualPendingRevision(nextGame.revision);
      session.transport.reportDiagnostic?.(
        "game",
        "state-applied",
        {
          phase: nextGame.phase,
          eventTypes: nextEvents.map((event) => event.type).join(","),
          activePlayerId:
            nextGame.players[nextGame.activePlayerIndex]?.id ?? null,
        },
        nextGame.revision,
      );
      setGame(structuredClone(nextGame));
      setEvents(nextEvents);
      setError(null);
    });
    void session.transport.requestSnapshot();
    return unsubscribe;
  }, [session]);

  useEffect(() => {
    if (!session?.transport.reportDiagnostic) return;
    const report = session.transport.reportDiagnostic.bind(session.transport);
    const onError = (event: ErrorEvent) =>
      report("error", "window-error", {
        message: event.message || "unknown",
        filename: event.filename?.slice(-180) || null,
        line: event.lineno,
        column: event.colno,
      });
    const onRejection = (event: PromiseRejectionEvent) =>
      report("error", "unhandled-rejection", {
        message:
          event.reason instanceof Error
            ? event.reason.message
            : String(event.reason).slice(0, 300),
      });
    const onVisibility = () =>
      report("transport", "visibility-change", {
        visibility: document.visibilityState,
      });
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [session]);

  useEffect(() => () => session?.transport.close(), [session]);

  useEffect(() => {
    if (
      !session ||
      !game ||
      session.role === "guest" ||
      visualPendingRevision !== null
    )
      return;
    const action = chooseBotAction(game);
    const playerId = botActorId(game);
    if (!action || !playerId) return;
    const delay = 700;
    const timer = window.setTimeout(() => {
      void session.transport
        .sendCommand({
          ...action,
          commandId: crypto.randomUUID(),
          playerId,
          expectedRevision: game.revision,
        } as GameCommand)
        .catch((reason) =>
          setError(
            reason instanceof Error
              ? reason.message
              : "Бот не смог сделать ход.",
          ),
        );
    }, delay);
    return () => window.clearTimeout(timer);
  }, [game, session, visualPendingRevision]);

  const startLocal = useCallback(
    (config: GameConfig, players: PlayerSetup[]) => {
      const initial = createGame(config, players);
      setGame(initial);
      setSession({
        transport: new LocalTransport(initial),
        selfPlayerId: players[0].id,
        local: true,
        role: "local",
      });
      return initial.id;
    },
    [],
  );

  const resumeLocal = useCallback((savedGame: GameState) => {
    setGame(savedGame);
    setSession({
      transport: new LocalTransport(savedGame),
      selfPlayerId: savedGame.players[0].id,
      local: true,
      role: "local",
    });
  }, []);

  const startHost = useCallback(
    (
      config: GameConfig,
      players: PlayerSetup[],
      credentials: RoomCredentials,
    ) => {
      const initial = createGame(config, players);
      void saveGame(initial);
      sessionStorage.setItem(
        `kalost-host-game-${credentials.roomId}`,
        initial.id,
      );
      setGame(initial);
      setSession({
        transport: new HostP2PTransport(initial, credentials),
        selfPlayerId: credentials.peerId,
        local: false,
        role: "host",
        roomId: credentials.roomId,
      });
    },
    [],
  );

  const resumeHost = useCallback(
    (savedGame: GameState, credentials: RoomCredentials) => {
      setGame(savedGame);
      setSession({
        transport: new HostP2PTransport(savedGame, credentials),
        selfPlayerId: credentials.peerId,
        local: false,
        role: "host",
        roomId: credentials.roomId,
      });
    },
    [],
  );

  const startGuest = useCallback(
    (credentials: RoomCredentials, hostId: string) => {
      setGame(null);
      setSession({
        transport: new GuestP2PTransport(credentials, hostId),
        selfPlayerId: credentials.peerId,
        local: false,
        role: "guest",
        roomId: credentials.roomId,
        credentials,
      });
    },
    [],
  );

  const leave = useCallback(() => {
    session?.transport.close();
    setSession(null);
    setGame(null);
    setEvents([]);
    setError(null);
    setVisualPendingRevision(null);
  }, [session]);

  useEffect(() => {
    const context = document.modelContext;
    if (!context?.registerTool) return;
    const lifecycle = new AbortController();
    const registrations = [
      context.registerTool(
        {
          name: "start_local_game",
          title: "Начать локальную партию",
          description:
            "Создаёт и открывает локальную партию Better One Monopoly для 2–6 игроков.",
          inputSchema: {
            type: "object",
            properties: {
              names: {
                type: "array",
                minItems: 2,
                maxItems: 6,
                items: { type: "string", minLength: 1, maxLength: 20 },
              },
              mode: { type: "string", enum: ["full", "quick"] },
              roundLimit: { type: "integer", enum: [20, 30, 40] },
            },
            required: ["names", "mode"],
            additionalProperties: false,
          },
          annotations: { readOnlyHint: false, untrustedContentHint: false },
          execute(input) {
            const value = input as {
              names?: unknown;
              mode?: unknown;
              roundLimit?: unknown;
            };
            if (
              !Array.isArray(value.names) ||
              value.names.length < 2 ||
              value.names.length > 6 ||
              !value.names.every(
                (name) =>
                  typeof name === "string" &&
                  name.trim().length > 0 &&
                  name.length <= 20,
              )
            )
              throw new Error("Нужно передать от 2 до 6 непустых имён.");
            if (value.mode !== "full" && value.mode !== "quick")
              throw new Error("Режим должен быть full или quick.");
            const count = value.names.length as 2 | 3 | 4 | 5 | 6;
            const limit =
              value.roundLimit === 20 || value.roundLimit === 40
                ? value.roundLimit
                : 30;
            const config: GameConfig = {
              schemaVersion: 1,
              mode: value.mode,
              playerCount: count,
              roundLimit: value.mode === "quick" ? limit : null,
              startingCash: 1500,
              passStartReward: 200,
              turnDurationSeconds: 90,
            };
            const players = value.names.map((name, index) => ({
              id: `local-${index + 1}`,
              name: name.trim(),
              token: WEB_TOKENS[index],
              color: WEB_COLORS[index],
            }));
            const gameId = startLocal(config, players);
            return { gameId, playerCount: count, mode: value.mode };
          },
        },
        { signal: lifecycle.signal },
      ),
      context.registerTool(
        {
          name: "read_game_state",
          title: "Прочитать состояние партии",
          description:
            "Возвращает текущий раунд, фазу, игроков и их капитал без изменения партии.",
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          annotations: { readOnlyHint: true, untrustedContentHint: false },
          execute() {
            if (!game) return { active: false };
            return {
              active: true,
              id: game.id,
              round: game.round,
              phase: game.phase,
              revision: game.revision,
              players: game.players.map((player) => ({
                name: player.name,
                cash: player.cash,
                position: player.position,
                bankrupt: player.bankrupt,
              })),
            };
          },
        },
        { signal: lifecycle.signal },
      ),
    ];
    registrations.forEach(
      (registration) =>
        void Promise.resolve(registration).catch(() => undefined),
    );
    return () => lifecycle.abort();
  }, [game, startLocal]);

  if (!session) {
    return (
      <GameLobby
        onStartLocal={startLocal}
        onResumeLocal={resumeLocal}
        onStartHost={startHost}
        onResumeHost={resumeHost}
        onStartGuest={startGuest}
      />
    );
  }

  if (!game) {
    if (session.role === "guest" && session.credentials) {
      return (
        <GuestWaitingRoom
          credentials={session.credentials}
          transport={session.transport}
          onLeave={leave}
        />
      );
    }
    return (
      <main className="connecting-screen">
        <div className="brand-mark">B1</div>
        <div className="connecting-spinner" />
        <h1>Строим P2P-мост</h1>
        <p>
          Хост поднимает игровое поле. Обычно это занимает несколько секунд.
        </p>
        <button className="secondary-button" onClick={leave}>
          Выйти в меню
        </button>
      </main>
    );
  }

  return (
    <GameScreen
      game={game}
      events={events}
      session={session}
      error={error}
      setError={setError}
      onLeave={leave}
      onMovementComplete={(revision) =>
        setVisualPendingRevision((pending) =>
          pending !== null && pending <= revision ? null : pending,
        )
      }
    />
  );
}

function GuestWaitingRoom({
  credentials,
  transport,
  onLeave,
}: {
  credentials: RoomCredentials;
  transport: ActiveSession["transport"];
  onLeave(): void;
}) {
  const [peers, setPeers] = useState<PublicPeer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState(
    transport.connectionState,
  );

  useEffect(() => {
    const unsubscribe = transport.subscribeStatus?.(setConnectionState);
    return unsubscribe;
  }, [transport]);

  useEffect(() => {
    let stopped = false;
    const poll = async () => {
      try {
        const response = await fetch(
          `/api/rooms/${credentials.roomId}?peerId=${encodeURIComponent(credentials.peerId)}&token=${encodeURIComponent(credentials.peerToken)}`,
        );
        const data = (await response.json()) as {
          room?: { peers: PublicPeer[] };
          error?: string;
        };
        if (!response.ok) throw new Error(data.error ?? "Комната недоступна.");
        if (!stopped) {
          setPeers(data.room?.peers ?? []);
          setError(null);
        }
      } catch (reason) {
        if (!stopped)
          setError(
            reason instanceof Error ? reason.message : "Комната недоступна.",
          );
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1200);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [credentials]);

  return (
    <main className="connecting-screen waiting-screen">
      <div className="brand-mark">B1</div>
      <div className={`connection-orb ${connectionState}`} aria-hidden="true">
        {connectionState === "connected" ? "✓" : "⋯"}
      </div>
      <p className="eyebrow">Комната {credentials.roomId}</p>
      <h1>Ждём, пока хост начнёт игру</h1>
      <p>
        Игроки уже в комнате. Поле откроется автоматически, когда хост нажмёт
        «Начать сетевую игру».
      </p>
      <div className="waiting-roster" aria-label="Игроки в комнате">
        {peers.map((peer) => (
          <div className="waiting-player" key={peer.id}>
            <span>{peer.role === "host" ? "👑" : "🎮"}</span>
            <strong>{peer.name}</strong>
            <small>{peer.role === "host" ? "хост" : "готовится"}</small>
          </div>
        ))}
      </div>
      <div className="waiting-status">
        <i className={connectionState} />
        {connectionState === "connected"
          ? "Соединение готово"
          : connectionState === "reconnecting"
            ? "Восстанавливаем соединение…"
            : "Подключаемся к хосту…"}
      </div>
      {error && <p className="form-error">{error}</p>}
      <button className="secondary-button" onClick={onLeave}>
        Выйти в меню
      </button>
    </main>
  );
}
