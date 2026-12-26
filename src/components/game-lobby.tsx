"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { defaultConfig } from "@/game/engine";
import { loadGame, loadSavedGames } from "@/game/persistence";
import type { GameConfig, GameState, PlayerSetup } from "@/game/types";
import type { PublicPeer, RoomCredentials } from "@/network/webrtc-transport";

const TOKENS = ["🐸", "🦆", "🛵", "🦝", "🦊", "🐙"];
const BOT_NAMES = [
  "Бот Борис",
  "Кибер Скуф",
  "Лорд Алгоритм",
  "Байт-Банкрот",
  "Робо Кекыч",
];
const COLORS = [
  "#fe5d73",
  "#58b9ff",
  "#d8ff3e",
  "#b789ff",
  "#ffad5a",
  "#66e0c2",
];
const NICKNAME_PRESETS = [
  "CEO Подъезда",
  "Граф Дедлайнов",
  "Князь Пельменей",
  "Архимаг Wi-Fi",
  "Скуф на Премиуме",
  "Босс Перекура",
  "Мэр Кринжеграда",
  "Капитан Кэшбек",
  "Титан Созвонов",
  "Барон Багфиксов",
  "Император Чатов",
  "Король Табличек",
  "Гений Рассрочки",
  "Шейх Шавермы",
  "Повелитель Пробок",
  "Гуру Голосовух",
  "Рыцарь Дивана",
  "Директор Мемов",
  "Магистр Отпуска",
  "Сеньор Понедельник",
  "Профессор Рофлов",
  "Адмирал Дедлайна",
  "Хранитель Холодильника",
  "Лорд Пятничный",
];

interface RoomResponse {
  room: {
    id: string;
    maxPlayers: 1 | 2 | 3 | 4 | 5 | 6;
    peers: PublicPeer[];
    expiresAt: number;
  };
  inviteToken: string;
  peerId: string;
  peerToken: string;
  botCount?: number;
  totalPlayers?: 2 | 3 | 4 | 5 | 6;
}

interface SavedGuest {
  credentials: RoomCredentials;
  hostId: string;
}

interface Invitation {
  roomId: string;
  inviteToken?: string;
}

interface GameLobbyProps {
  onStartLocal(config: GameConfig, players: PlayerSetup[]): void;
  onResumeLocal(game: GameState): void;
  onStartHost(
    config: GameConfig,
    players: PlayerSetup[],
    credentials: RoomCredentials,
  ): void;
  onResumeHost(game: GameState, credentials: RoomCredentials): void;
  onStartGuest(credentials: RoomCredentials, hostId: string): void;
}

const makePlayers = (
  names: string[],
  ids?: string[],
  botCount = 0,
): PlayerSetup[] =>
  names.map((name, index) => ({
    id: ids?.[index] ?? `local-${index + 1}`,
    name: name.trim() || `Игрок ${index + 1}`,
    token: TOKENS[index],
    color: COLORS[index],
    isBot: index >= names.length - botCount,
  }));

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok)
    throw new Error(data.error ?? "Что-то пошло не по-мемному.");
  return data;
}

export function GameLobby({
  onStartLocal,
  onResumeLocal,
  onStartHost,
  onResumeHost,
  onStartGuest,
}: GameLobbyProps) {
  const rules = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<"local" | "online">("local");
  const [players, setPlayers] = useState<2 | 3 | 4 | 5 | 6>(2);
  const [botCount, setBotCount] = useState(0);
  const humanCount = players - botCount;
  const [mode, setMode] = useState<"full" | "quick">("full");
  const [randomMode, setRandomMode] = useState<"classic" | "balanced">(
    "classic",
  );
  const [roundLimit, setRoundLimit] = useState<20 | 30 | 40>(30);
  const [turnDuration, setTurnDuration] = useState<60 | 90 | 120 | null>(90);
  const [names, setNames] = useState([
    "Кекыч",
    "Жмых",
    "Скуф",
    "Биба",
    "Лиса",
    "Осьминог",
  ]);
  const [onlineName, setOnlineName] = useState("Кекыч");
  const [joinName, setJoinName] = useState("Жмых");
  const [joinCode, setJoinCode] = useState("");
  const [hostRoom, setHostRoom] = useState<RoomResponse | null>(null);
  const [roomPeers, setRoomPeers] = useState<PublicPeer[]>([]);
  const [savedGames, setSavedGames] = useState<GameState[]>([]);
  const [hostSavedGame, setHostSavedGame] = useState<GameState | null>(null);
  const [savedGuest, setSavedGuest] = useState<SavedGuest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const [profileReady, setProfileReady] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [suggestedName, setSuggestedName] = useState(NICKNAME_PRESETS[0]);
  const invitation = useMemo(() => {
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    const roomId = params.get("room")?.trim().toUpperCase();
    if (!roomId) return null;
    return {
      roomId,
      inviteToken: params.get("invite") ?? undefined,
    } satisfies Invitation;
  }, []);
  const [activeInvitation, setActiveInvitation] = useState<Invitation | null>(
    invitation,
  );

  useEffect(() => {
    const savedName = localStorage.getItem("kalost-profile-name")?.trim();
    if (savedName) setSuggestedName(savedName.slice(0, 20));
  }, []);

  useEffect(() => {
    if (!activeInvitation) return;
    setKind("online");
    const stored = sessionStorage.getItem(
      `kalost-guest-${activeInvitation.roomId}`,
    );
    if (!stored) return;
    try {
      setSavedGuest(JSON.parse(stored) as SavedGuest);
    } catch {
      sessionStorage.removeItem(`kalost-guest-${activeInvitation.roomId}`);
    }
  }, [activeInvitation]);

  useEffect(() => {
    let stopped = false;
    const restore = async () => {
      const games = await loadSavedGames();
      if (!stopped)
        setSavedGames(games.filter((game) => game.phase !== "finished"));

      const roomId = new URLSearchParams(window.location.search).get(
        "hostRoom",
      );
      if (!roomId) return;
      const storedRoom = sessionStorage.getItem(`kalost-host-${roomId}`);
      const gameId = sessionStorage.getItem(`kalost-host-game-${roomId}`);
      if (!storedRoom) return;
      try {
        const room = JSON.parse(storedRoom) as RoomResponse;
        const game = gameId ? await loadGame(gameId) : null;
        if (!stopped) {
          setKind("online");
          setPlayers(
            room.totalPlayers ??
              (Math.max(2, room.room.maxPlayers) as 2 | 3 | 4 | 5 | 6),
          );
          setBotCount(room.botCount ?? 0);
          setHostRoom(room);
          setRoomPeers(room.room.peers);
          setHostSavedGame(game);
        }
      } catch {
        sessionStorage.removeItem(`kalost-host-${roomId}`);
      }
    };
    void restore().catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, []);

  useEffect(() => {
    if (!hostRoom) return;
    let stopped = false;
    const poll = async () => {
      try {
        const result = await jsonRequest<{ room: RoomResponse["room"] }>(
          `/api/rooms/${hostRoom.room.id}?peerId=${hostRoom.peerId}&token=${hostRoom.peerToken}`,
        );
        if (!stopped) setRoomPeers(result.room.peers);
      } catch (reason) {
        if (!stopped)
          setError(
            reason instanceof Error ? reason.message : "Комната потерялась.",
          );
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1200);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [hostRoom]);

  useEffect(() => {
    if (!copyNotice) return;
    const timer = window.setTimeout(() => setCopyNotice(null), 2400);
    return () => window.clearTimeout(timer);
  }, [copyNotice]);

  const updateName = (index: number, value: string) =>
    setNames((current) =>
      current.map((name, position) => (position === index ? value : name)),
    );
  const config = () =>
    defaultConfig(players, mode, roundLimit, turnDuration, randomMode);

  const createOnlineRoom = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await jsonRequest<RoomResponse>("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ hostName: onlineName, maxPlayers: humanCount }),
      });
      const configuredRoom = { ...result, botCount, totalPlayers: players };
      setHostRoom(configuredRoom);
      setRoomPeers(result.room.peers);
      sessionStorage.setItem(
        `kalost-host-${result.room.id}`,
        JSON.stringify(configuredRoom),
      );
      const url = new URL(window.location.href);
      url.search = "";
      url.searchParams.set("hostRoom", result.room.id);
      window.history.replaceState(null, "", url);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Комнату создать не удалось.",
      );
    } finally {
      setBusy(false);
    }
  };

  const joinOnlineRoom = async (
    target: Invitation | null = activeInvitation,
  ) => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      const result = await jsonRequest<Omit<RoomResponse, "inviteToken">>(
        `/api/rooms/${target.roomId}/join`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            inviteToken: target.inviteToken,
            name: joinName,
          }),
        },
      );
      const host = result.room.peers.find((peer) => peer.role === "host");
      if (!host) throw new Error("Хост комнаты не найден.");
      const saved = {
        credentials: {
          roomId: result.room.id,
          peerId: result.peerId,
          peerToken: result.peerToken,
        },
        hostId: host.id,
      };
      sessionStorage.setItem(
        `kalost-guest-${result.room.id}`,
        JSON.stringify(saved),
      );
      const url = new URL(window.location.href);
      url.search = "";
      url.searchParams.set("room", result.room.id);
      if (target.inviteToken)
        url.searchParams.set("invite", target.inviteToken);
      window.history.replaceState(null, "", url);
      onStartGuest(saved.credentials, saved.hostId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Войти не удалось.");
      setBusy(false);
    }
  };

  const shareLink =
    hostRoom && typeof window !== "undefined"
      ? `${window.location.origin}/?room=${hostRoom.room.id}&invite=${hostRoom.inviteToken}`
      : "";

  const copyInvite = async () => {
    try {
      await navigator.clipboard.writeText(shareLink);
      setCopyNotice("Ссылка-приглашение скопирована");
    } catch {
      setCopyNotice("Не удалось скопировать ссылку");
    }
  };

  const launchHost = () => {
    if (!hostRoom || roomPeers.length !== humanCount) return;
    const setups = makePlayers(
      [...roomPeers.map((peer) => peer.name), ...BOT_NAMES.slice(0, botCount)],
      [
        ...roomPeers.map((peer) => peer.id),
        ...Array.from({ length: botCount }, (_, index) => `bot-${index + 1}`),
      ],
      botCount,
    );
    onStartHost(config(), setups, {
      roomId: hostRoom.room.id,
      peerId: hostRoom.peerId,
      peerToken: hostRoom.peerToken,
    });
  };

  const resumeHost = () => {
    if (!hostRoom || !hostSavedGame) return;
    onResumeHost(hostSavedGame, {
      roomId: hostRoom.room.id,
      peerId: hostRoom.peerId,
      peerToken: hostRoom.peerToken,
    });
  };

  const chooseRandomName = () => {
    setProfileName("");
    setSuggestedName((current) => {
      const alternatives = NICKNAME_PRESETS.filter((name) => name !== current);
      return alternatives[Math.floor(Math.random() * alternatives.length)];
    });
  };

  const confirmProfile = () => {
    const chosen = (profileName.trim() || suggestedName).slice(0, 20);
    setNames((current) =>
      current.map((name, index) => (index === 0 ? chosen : name)),
    );
    setOnlineName(chosen);
    setJoinName(chosen);
    localStorage.setItem("kalost-profile-name", chosen);
    setProfileReady(true);
  };

  const leaveBrokenInvitation = (focusCode = false) => {
    setActiveInvitation(null);
    setError(null);
    setKind("online");
    const url = new URL(window.location.href);
    url.search = "";
    window.history.replaceState(null, "", url);
    if (focusCode)
      window.setTimeout(() => document.getElementById("join-code")?.focus());
  };

  return (
    <main className={profileReady ? "lobby-shell configuring" : "lobby-shell"}>
      {copyNotice && (
        <div className="copy-toast" role="status" aria-live="polite">
          {copyNotice}
        </div>
      )}
      <header className="brand-panel">
        <h1 aria-label="Better One Monopoly">
          Better One <span>Monopoly</span>
        </h1>
        <p>Покупай районы, собирай аренду, разоряй друзей.</p>
      </header>

      <section className="setup-card" aria-labelledby="setup-title">
        {!profileReady ? (
          <div className="welcome-step">
            <div className="ticket-header">
              <span>{activeInvitation ? "Приглашение" : "Билет в город"}</span>
              <span>2–6 игроков</span>
            </div>
            <h2 id="setup-title">
              {activeInvitation ? "Тебя уже ждут!" : "Как тебя зовут?"}
            </h2>
            <p className="setup-hint">
              {activeInvitation
                ? `Выбери ник для комнаты ${activeInvitation.roomId}.`
                : "Придумай ник или доверь выбор кубику."}
            </p>
            <div className="nickname-composer">
              <input
                aria-label="Ваш ник"
                value={profileName}
                maxLength={20}
                placeholder={suggestedName}
                onChange={(event) => setProfileName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") confirmProfile();
                }}
              />
              <button
                className="nickname-die"
                type="button"
                onClick={chooseRandomName}
                aria-label="Выбрать случайный ник"
                title="Ещё один случайный ник"
              >
                <svg
                  width="32"
                  height="32"
                  viewBox="0 0 32 32"
                  aria-hidden="true"
                >
                  <rect
                    x="4"
                    y="4"
                    width="24"
                    height="24"
                    rx="6"
                    fill="white"
                    stroke="currentColor"
                    strokeWidth="2.5"
                  />
                  <path
                    stroke="currentColor"
                    strokeWidth="4"
                    strokeLinecap="round"
                    d="M10.5 10.5h0m11 0h0M16 16h0m-5.5 5.5h0m11 0h0"
                  />
                </svg>
              </button>
            </div>
            <button className="primary-button" onClick={confirmProfile}>
              {activeInvitation ? "Продолжить к приглашению" : "Начать"}
              <span aria-hidden="true">→</span>
            </button>
            <div className="ticket-footer">
              <span>С друзьями или ботами</span>
              <button type="button" onClick={() => rules.current?.showModal()}>
                Как играть?
              </button>
            </div>
            <dialog className="rules" ref={rules} aria-labelledby="rules-title">
              <h2 id="rules-title">Как играть</h2>
              <p>
                Собери от 2 до 6 игроков за одним экраном или создай комнату по
                сети. Свободные места можно отдать ботам.
              </p>
              <p>
                <b>В свой ход</b> брось кубики. Попал на свободный участок? Купи
                его или отправь на аукцион. На чужом придётся заплатить аренду.
              </p>
              <p>
                <b>Собери все участки одного цвета,</b> чтобы строить филиалы и
                получать больше аренды. Недостающий участок можно выменять у
                соседа.
              </p>
              <p>
                <b>В полной партии</b> побеждает последний, кто не обанкротился.
                В быстрой — тот, у кого больше капитала после последнего раунда.
              </p>
              <form method="dialog">
                <button className="primary-button">Понятно</button>
              </form>
            </dialog>
          </div>
        ) : (
          <>
            <div className="profile-strip">
              <span>
                Сегодня ты — <b>{names[0]}</b>
              </span>
              <button type="button" onClick={() => setProfileReady(false)}>
                Сменить ник
              </button>
            </div>
            <div className="lobby-tabs" role="group" aria-label="Способ игры">
              <button
                className={kind === "local" ? "active" : ""}
                aria-pressed={kind === "local"}
                onClick={() => setKind("local")}
              >
                <i aria-hidden="true" />
                За одним экраном
              </button>
              <button
                className={kind === "online" ? "active" : ""}
                aria-pressed={kind === "online"}
                onClick={() => setKind("online")}
              >
                <i aria-hidden="true" />
                По сети P2P
              </button>
            </div>
            <p className="eyebrow">Новая партия</p>
            <h2 id="setup-title">
              {activeInvitation && kind === "online"
                ? `Комната ${activeInvitation.roomId}`
                : "Собираем друзей"}
            </h2>
            <p className="setup-hint">
              {kind === "local"
                ? "Настрой стол, раздай имена — и можно начинать."
                : activeInvitation
                  ? "Введи имя, чтобы присоединиться к этой партии."
                  : "Создай комнату и отправь ссылку своим игрокам."}
            </p>

            {!activeInvitation || kind === "local" ? (
              <>
                <div className="setup-block">
                  <span className="setup-label">Игроков</span>
                  <div className="player-count-slider">
                    <input
                      type="range"
                      min="2"
                      max="6"
                      step="1"
                      value={players}
                      aria-label="Количество игроков"
                      disabled={kind === "online" && Boolean(hostRoom)}
                      onChange={(event) => {
                        const count = Number(event.target.value) as
                          2 | 3 | 4 | 5 | 6;
                        setPlayers(count);
                        setBotCount((current) => Math.min(current, count - 1));
                      }}
                      style={
                        {
                          "--slider-progress": `${((players - 2) / 4) * 100}%`,
                        } as React.CSSProperties
                      }
                    />
                    <div aria-hidden="true">
                      {[2, 3, 4, 5, 6].map((count) => (
                        <span
                          className={players === count ? "active" : ""}
                          key={count}
                        >
                          {count}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="setup-block">
                  <span className="setup-label">ИИ-соперников: {botCount}</span>
                  <div className="bot-count-control">
                    <input
                      type="range"
                      min="0"
                      max={players - 1}
                      value={botCount}
                      aria-label="Количество ботов"
                      disabled={kind === "online" && Boolean(hostRoom)}
                      onChange={(event) =>
                        setBotCount(Number(event.target.value))
                      }
                    />
                    <span>
                      🤖{" "}
                      {botCount
                        ? `Людей: ${humanCount} · Ботов: ${botCount}`
                        : "Только люди"}
                    </span>
                  </div>
                  {kind === "online" && hostRoom && (
                    <small className="setup-note">
                      Состав комнаты зафиксирован после создания.
                    </small>
                  )}
                </div>
                <div className="setup-block">
                  <span className="setup-label">Режим</span>
                  <div className="mode-grid">
                    <button
                      className={
                        mode === "full" ? "mode-card active" : "mode-card"
                      }
                      aria-pressed={mode === "full"}
                      onClick={() => setMode("full")}
                    >
                      <strong>До последнего</strong>
                      <span>Классическая партия без лимита</span>
                    </button>
                    <button
                      className={
                        mode === "quick" ? "mode-card active" : "mode-card"
                      }
                      aria-pressed={mode === "quick"}
                      onClick={() => setMode("quick")}
                    >
                      <strong>Быстрый замес</strong>
                      <span>Победа по общему капиталу</span>
                    </button>
                  </div>
                </div>
                {mode === "quick" && (
                  <div className="setup-block">
                    <span className="setup-label">Раундов</span>
                    <div className="segmented">
                      {[20, 30, 40].map((limit) => (
                        <button
                          key={limit}
                          className={roundLimit === limit ? "active" : ""}
                          aria-pressed={roundLimit === limit}
                          onClick={() => setRoundLimit(limit as 20 | 30 | 40)}
                        >
                          {limit}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="setup-block">
                  <span className="setup-label">Время на ход</span>
                  <div className="segmented timer-options">
                    {([60, 90, 120, null] as const).map((seconds) => (
                      <button
                        key={seconds ?? "none"}
                        className={turnDuration === seconds ? "active" : ""}
                        aria-pressed={turnDuration === seconds}
                        onClick={() => setTurnDuration(seconds)}
                      >
                        {seconds ? `${seconds} сек` : "Без таймера"}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="setup-block">
                  <span className="setup-label">Как работают кубики</span>
                  <div className="mode-grid">
                    <button
                      className={
                        randomMode === "classic"
                          ? "mode-card active"
                          : "mode-card"
                      }
                      aria-pressed={randomMode === "classic"}
                      onClick={() => setRandomMode("classic")}
                    >
                      <strong>🎲 Классический</strong>
                      <span>Две независимые кости, без подсказок судьбы.</span>
                    </button>
                    <button
                      className={
                        randomMode === "balanced"
                          ? "mode-card active"
                          : "mode-card"
                      }
                      aria-pressed={randomMode === "balanced"}
                      onClick={() => setRandomMode("balanced")}
                    >
                      <strong>⚖️ Щадящий</strong>
                      <span>
                        Больше шансов на покупку, меньше — на мгновенный долг.
                        Без гарантий.
                      </span>
                    </button>
                  </div>
                </div>
              </>
            ) : null}

            {kind === "local" ? (
              <>
                {savedGames.length > 0 && (
                  <div className="saved-game-card">
                    <div>
                      <span>Последнее сохранение</span>
                      <strong>
                        {savedGames[0].players
                          .map((player) => player.name)
                          .join(" · ")}
                      </strong>
                      <small>
                        Раунд {savedGames[0].round} · ревизия{" "}
                        {savedGames[0].revision}
                      </small>
                    </div>
                    <button
                      className="secondary-button"
                      onClick={() => onResumeLocal(savedGames[0])}
                    >
                      Продолжить
                    </button>
                  </div>
                )}
                <div className="player-inputs">
                  {Array.from({ length: players }, (_, index) =>
                    index < humanCount ? (
                      <label key={index}>
                        <span>{TOKENS[index]}</span>
                        <input
                          value={names[index]}
                          maxLength={20}
                          onChange={(event) =>
                            updateName(index, event.target.value)
                          }
                          aria-label={`Имя игрока ${index + 1}`}
                        />
                      </label>
                    ) : (
                      <div className="bot-slot" key={index}>
                        <span>{TOKENS[index]}</span> 🤖{" "}
                        {BOT_NAMES[index - humanCount]}
                      </div>
                    ),
                  )}
                </div>
                <button
                  className="primary-button"
                  onClick={() =>
                    onStartLocal(
                      config(),
                      makePlayers(
                        [
                          ...names.slice(0, humanCount),
                          ...BOT_NAMES.slice(0, botCount),
                        ],
                        undefined,
                        botCount,
                      ),
                    )
                  }
                >
                  Играть локально <span>→</span>
                </button>
              </>
            ) : activeInvitation ? (
              <div className="join-card">
                <label className="name-field">
                  <span>Ваше имя</span>
                  <input
                    value={joinName}
                    maxLength={20}
                    onChange={(event) => setJoinName(event.target.value)}
                  />
                </label>
                {savedGuest && (
                  <button
                    className="secondary-button"
                    onClick={() =>
                      onStartGuest(savedGuest.credentials, savedGuest.hostId)
                    }
                  >
                    Вернуться в партию
                  </button>
                )}
                <button
                  className="primary-button"
                  disabled={busy || !joinName.trim()}
                  onClick={() => void joinOnlineRoom()}
                >
                  {busy ? "Подключаем…" : "Войти в комнату"}
                </button>
                <p className="network-note">
                  Игра использует прямое WebRTC-соединение. В строгих
                  корпоративных сетях подключение может не пройти без TURN.
                </p>
                {error && (
                  <div className="invite-recovery">
                    <strong>Приглашение не сработало?</strong>
                    <p>
                      Можно создать новую комнату или войти в другую по коду.
                    </p>
                    <div>
                      <button onClick={() => leaveBrokenInvitation(false)}>
                        Создать комнату
                      </button>
                      <button onClick={() => leaveBrokenInvitation(true)}>
                        Войти по коду
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : hostRoom ? (
              <div className="room-card">
                <div className="room-code">
                  <span>Код комнаты</span>
                  <strong>{hostRoom.room.id}</strong>
                </div>
                <button className="copy-link" onClick={() => void copyInvite()}>
                  Скопировать ссылку-приглашение
                </button>
                <div className="room-roster">
                  {Array.from({ length: players }, (_, index) => {
                    const peer = roomPeers[index];
                    const botName =
                      index >= humanCount
                        ? BOT_NAMES[index - humanCount]
                        : null;
                    return (
                      <div
                        className={peer || botName ? "filled" : ""}
                        key={index}
                      >
                        <span>{TOKENS[index]}</span>
                        {peer?.name ??
                          (botName ? `🤖 ${botName}` : "Ждём игрока…")}
                      </div>
                    );
                  })}
                </div>
                {hostSavedGame && (
                  <button className="secondary-button" onClick={resumeHost}>
                    Восстановить сохранённую партию
                  </button>
                )}
                <button
                  className="primary-button"
                  disabled={roomPeers.length !== humanCount}
                  onClick={launchHost}
                >
                  {roomPeers.length === humanCount
                    ? "Начать сетевую игру"
                    : `Игроков: ${roomPeers.length}/${humanCount}`}
                </button>
              </div>
            ) : (
              <div className="join-card">
                <label className="name-field">
                  <span>Имя хоста</span>
                  <input
                    value={onlineName}
                    maxLength={20}
                    onChange={(event) => setOnlineName(event.target.value)}
                  />
                </label>
                <button
                  className="primary-button"
                  disabled={busy || !onlineName.trim()}
                  onClick={createOnlineRoom}
                >
                  {busy ? "Создаём…" : "Создать комнату"}
                </button>
                <p className="network-note">
                  Гости подключаются по ссылке или коду. Игровые ходы идут
                  напрямую между браузерами.
                </p>
                <div className="lobby-divider">
                  <span>или войти в готовую комнату</span>
                </div>
                <label className="name-field room-code-field">
                  <span>Код приглашения</span>
                  <input
                    id="join-code"
                    value={joinCode}
                    maxLength={8}
                    inputMode="text"
                    autoCapitalize="characters"
                    placeholder="Например, 5D5D911D"
                    onChange={(event) =>
                      setJoinCode(
                        event.target.value
                          .toUpperCase()
                          .replace(/[^A-F0-9]/g, ""),
                      )
                    }
                  />
                </label>
                <label className="name-field">
                  <span>Ваше имя</span>
                  <input
                    value={joinName}
                    maxLength={20}
                    onChange={(event) => setJoinName(event.target.value)}
                  />
                </label>
                <button
                  className="secondary-button join-by-code"
                  disabled={busy || joinCode.length !== 8 || !joinName.trim()}
                  onClick={() =>
                    void joinOnlineRoom({ roomId: joinCode.toUpperCase() })
                  }
                >
                  {busy ? "Подключаем…" : "Войти по коду"}
                </button>
              </div>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </section>
    </main>
  );
}
