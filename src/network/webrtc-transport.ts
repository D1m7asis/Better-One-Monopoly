import {
  applyGameCommand,
  calculateNetWorth,
  EngineError,
} from "@/game/engine";
import { cryptoRandom } from "@/game/random";
import { saveGame } from "@/game/persistence";
import type {
  ConnectionState,
  DiagnosticCategory,
  DiagnosticDetails,
  GameCommand,
  GameEvent,
  GameState,
  ResumableGamePhase,
  Transport,
} from "@/game/types";
import {
  parseChannelMessage,
  type ChannelMessage,
  type SignalPayload,
} from "./protocol";

export interface RoomCredentials {
  roomId: string;
  peerId: string;
  peerToken: string;
}

export interface PublicPeer {
  id: string;
  name: string;
  role: "host" | "guest";
  joinedAt: number;
}

type StateListener = (state: GameState, events: GameEvent[]) => void;
type StatusListener = (state: ConnectionState, message?: string) => void;

const candidatePayload = (candidate: RTCIceCandidate) => {
  const value = candidate.toJSON();
  return {
    candidate: value.candidate ?? "",
    sdpMid: value.sdpMid,
    sdpMLineIndex: value.sdpMLineIndex,
    usernameFragment: value.usernameFragment,
  };
};

const FALLBACK_ICE_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }],
  iceCandidatePoolSize: 4,
};

const inferResumePhase = (game: GameState): ResumableGamePhase => {
  if (game.pendingDebt) return "debt";
  if (game.auction) return "auction";
  if (game.pendingPurchase) return "awaiting-purchase";
  if (game.extraRoll) return "awaiting-end";
  return "awaiting-roll";
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const payload = (await response.json()) as T & { error?: string };
  if (!response.ok)
    throw new Error(payload.error ?? "Ошибка сетевого запроса.");
  return payload;
}

abstract class BaseP2PTransport implements Transport {
  protected stateListeners = new Set<StateListener>();
  protected statusListeners = new Set<StatusListener>();
  protected status: ConnectionState = "connecting";
  protected stopped = false;
  private iceConfigPromise?: Promise<RTCConfiguration>;

  protected constructor(
    private readonly diagnosticCredentials: RoomCredentials,
  ) {}

  get connectionState(): ConnectionState {
    return this.status;
  }

  subscribe(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  subscribeStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => this.statusListeners.delete(listener);
  }

  protected setStatus(status: ConnectionState, message?: string) {
    const previous = this.status;
    this.status = status;
    this.statusListeners.forEach((listener) => listener(status, message));
    if (previous !== status || message)
      this.reportDiagnostic("transport", "status", {
        previous,
        status,
        message: message ?? null,
      });
  }

  reportDiagnostic(
    category: DiagnosticCategory,
    event: string,
    details?: DiagnosticDetails,
    revision?: number,
  ) {
    const credentials = this.diagnosticCredentials;
    void fetch(`/api/rooms/${credentials.roomId}/diagnostics`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        peerId: credentials.peerId,
        token: credentials.peerToken,
        category,
        event,
        revision,
        details,
        clientAt: Date.now(),
      }),
      keepalive: true,
    }).catch(() => undefined);
  }

  protected async sendSignal(
    credentials: RoomCredentials,
    targetId: string,
    payload: SignalPayload,
  ) {
    await api(`/api/rooms/${credentials.roomId}/signal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        senderId: credentials.peerId,
        token: credentials.peerToken,
        targetId,
        payload,
      }),
    });
    if (payload.type !== "candidate")
      this.reportDiagnostic("signaling", "signal-sent", {
        type: payload.type,
        targetId,
      });
  }

  protected async pollSignals(credentials: RoomCredentials) {
    const result = await api<{
      signals: Array<{ senderId: string; payload: SignalPayload }>;
    }>(
      `/api/rooms/${credentials.roomId}/signal?peerId=${encodeURIComponent(credentials.peerId)}&token=${encodeURIComponent(credentials.peerToken)}`,
    );
    if (result.signals.length)
      this.reportDiagnostic("signaling", "signals-received", {
        count: result.signals.length,
        types: result.signals.map((signal) => signal.payload.type).join(","),
      });
    return result;
  }

  protected getIceConfig(credentials: RoomCredentials) {
    this.iceConfigPromise ??= api<{ iceServers: RTCIceServer[] }>(
      "/api/turn-credentials",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          roomId: credentials.roomId,
          peerId: credentials.peerId,
          token: credentials.peerToken,
        }),
      },
    )
      .then(({ iceServers }) => {
        this.reportDiagnostic("transport", "ice-config-loaded", {
          serverGroups: iceServers.length,
          hasTurn: iceServers.some((server) =>
            (Array.isArray(server.urls) ? server.urls : [server.urls]).some(
              (url) => url.startsWith("turn:") || url.startsWith("turns:"),
            ),
          ),
        });
        return { iceServers, iceCandidatePoolSize: 4 };
      })
      .catch((error: unknown) => {
        this.reportDiagnostic("error", "ice-config-fallback", {
          message: error instanceof Error ? error.message : "unknown",
        });
        return FALLBACK_ICE_CONFIG;
      });
    return this.iceConfigPromise;
  }

  abstract sendCommand(command: GameCommand): Promise<void>;
  abstract requestSnapshot(): Promise<void>;
  abstract close(): void;
}

export class HostP2PTransport extends BaseP2PTransport {
  private readonly connections = new Map<string, RTCPeerConnection>();
  private readonly channels = new Map<string, RTCDataChannel>();
  private readonly candidateQueues = new Map<string, RTCIceCandidateInit[]>();
  private peerPoll?: ReturnType<typeof setInterval>;
  private signalPoll?: ReturnType<typeof setInterval>;
  private pausedPhase: ResumableGamePhase | null = null;
  private pausedDecisionRemaining: number | null = null;
  private pausedTradeRemaining: number | null = null;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private busyPeers = false;
  private busySignals = false;
  private readonly retryAt = new Map<string, number>();
  private readonly disconnectTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly negotiationTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  constructor(
    private game: GameState,
    private readonly credentials: RoomCredentials,
  ) {
    super(credentials);
    if (this.game.phase === "paused")
      this.pausedPhase = this.game.resumePhase ?? inferResumePhase(this.game);
    this.setStatus("connecting");
    this.reportDiagnostic(
      "transport",
      "host-created",
      {
        playerCount: game.players.length,
        phase: game.phase,
        userAgent: navigator.userAgent.slice(0, 250),
      },
      game.revision,
    );
    void this.tickPeers();
    void this.tickSignals();
    this.peerPoll = setInterval(() => void this.tickPeers(), 1200);
    this.signalPoll = setInterval(() => void this.tickSignals(), 700);
  }

  subscribe(listener: StateListener): () => void {
    const unsubscribe = super.subscribe(listener);
    listener(this.game, [{ type: "snapshot", revision: this.game.revision }]);
    return unsubscribe;
  }

  private async tickPeers() {
    if (this.stopped || this.busyPeers) return;
    this.busyPeers = true;
    try {
      const result = await api<{ room: { peers: PublicPeer[] } }>(
        `/api/rooms/${this.credentials.roomId}?peerId=${encodeURIComponent(this.credentials.peerId)}&token=${encodeURIComponent(this.credentials.peerToken)}`,
      );
      const guests = result.room.peers.filter((peer) => peer.role === "guest");
      if (guests.length !== this.connections.size)
        this.reportDiagnostic(
          "transport",
          "peer-roster",
          {
            guests: guests.length,
            connections: this.connections.size,
          },
          this.game.revision,
        );
      for (const guest of guests) {
        const existing = this.connections.get(guest.id);
        const retryReady = (this.retryAt.get(guest.id) ?? 0) <= Date.now();
        if (
          retryReady &&
          (!existing || ["closed", "failed"].includes(existing.connectionState))
        )
          await this.createConnection(guest.id);
        else if (retryReady && existing?.connectionState === "disconnected")
          await this.createConnection(guest.id);
      }
      if (guests.length === 0) {
        const botsOnly = this.game.players.every(
          (player) => player.id === this.credentials.peerId || player.isBot,
        );
        this.setStatus(
          botsOnly ? "connected" : "connecting",
          botsOnly ? undefined : "Ждём друзей.",
        );
      }
    } catch (error) {
      this.setStatus(
        "reconnecting",
        error instanceof Error ? error.message : undefined,
      );
    } finally {
      this.busyPeers = false;
    }
  }

  private async createConnection(peerId: string) {
    const previous = this.connections.get(peerId);
    const iceConfig = await this.getIceConfig(this.credentials);
    // The roster and the guest's ready signal can trigger the same offer.
    if (this.stopped || this.connections.get(peerId) !== previous) return;
    this.reportDiagnostic(
      "transport",
      "connection-attempt",
      {
        peerId,
        attemptAfterState: previous?.connectionState ?? "none",
      },
      this.game.revision,
    );
    const previousTimer = this.negotiationTimers.get(peerId);
    if (previousTimer) clearTimeout(previousTimer);
    this.candidateQueues.delete(peerId);
    previous?.close();
    const connection = new RTCPeerConnection(iceConfig);
    const channel = connection.createDataChannel("kalost-game", {
      ordered: true,
    });
    this.connections.set(peerId, connection);
    this.negotiationTimers.set(
      peerId,
      setTimeout(() => {
        this.negotiationTimers.delete(peerId);
        if (
          this.connections.get(peerId) === connection &&
          connection.connectionState !== "connected"
        ) {
          this.retryAt.set(peerId, Date.now());
          this.reportDiagnostic(
            "error",
            "negotiation-timeout",
            {
              peerId,
              connectionState: connection.connectionState,
              iceConnectionState: connection.iceConnectionState,
              signalingState: connection.signalingState,
            },
            this.game.revision,
          );
          connection.close();
        }
      }, 15_000),
    );
    this.bindChannel(peerId, channel);
    connection.onicecandidate = (event) => {
      if (event.candidate)
        void this.sendSignal(this.credentials, peerId, {
          type: "candidate",
          candidate: candidatePayload(event.candidate),
        });
    };
    connection.onconnectionstatechange = () => {
      if (this.connections.get(peerId) !== connection) return;
      this.reportDiagnostic(
        "transport",
        "peer-connection-state",
        {
          peerId,
          connectionState: connection.connectionState,
          iceConnectionState: connection.iceConnectionState,
          signalingState: connection.signalingState,
        },
        this.game.revision,
      );
      if (connection.connectionState === "connected") {
        const negotiationTimer = this.negotiationTimers.get(peerId);
        if (negotiationTimer) clearTimeout(negotiationTimer);
        this.negotiationTimers.delete(peerId);
        const timer = this.disconnectTimers.get(peerId);
        if (timer) clearTimeout(timer);
        this.disconnectTimers.delete(peerId);
        this.retryAt.delete(peerId);
        this.markPeer(peerId, true);
      } else if (connection.connectionState === "disconnected") {
        // ICE can briefly report "disconnected" while it is recovering.
        // Do not pause the whole game or recreate the offer immediately.
        this.retryAt.set(peerId, Date.now() + 8_000);
        if (!this.disconnectTimers.has(peerId)) {
          const timer = setTimeout(() => {
            this.disconnectTimers.delete(peerId);
            if (connection.connectionState === "disconnected")
              this.markPeer(peerId, false);
          }, 8_000);
          this.disconnectTimers.set(peerId, timer);
        }
      } else if (["failed", "closed"].includes(connection.connectionState)) {
        this.retryAt.set(peerId, Date.now() + 2_000);
        this.markPeer(peerId, false);
      }
    };
    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);
    await this.sendSignal(this.credentials, peerId, {
      type: "offer",
      sdp: offer.sdp ?? "",
    });
  }

  private bindChannel(peerId: string, channel: RTCDataChannel) {
    this.channels.set(peerId, channel);
    channel.onopen = () => {
      if (this.channels.get(peerId) !== channel) return;
      this.reportDiagnostic(
        "channel",
        "channel-open",
        {
          peerId,
          readyState: channel.readyState,
        },
        this.game.revision,
      );
      this.setStatus("connected");
      this.markPeer(peerId, true);
      this.sendTo(peerId, {
        type: "state",
        state: this.game,
        events: [{ type: "snapshot", revision: this.game.revision }],
      });
    };
    channel.onmessage = (event) => {
      try {
        void this.handleChannelMessage(
          peerId,
          parseChannelMessage(String(event.data)),
        );
      } catch {
        this.sendTo(peerId, {
          type: "state",
          state: this.game,
          events: [{ type: "snapshot", revision: this.game.revision }],
        });
      }
    };
    channel.onclose = () => {
      if (this.channels.get(peerId) === channel) {
        this.reportDiagnostic(
          "channel",
          "channel-close",
          {
            peerId,
          },
          this.game.revision,
        );
        this.markPeer(peerId, false);
      }
    };
  }

  private markPeer(peerId: string, connected: boolean) {
    const player = this.game.players.find(
      (candidate) => candidate.id === peerId,
    );
    if (!player || player.connected === connected) return;
    player.connected = connected;
    this.game.revision += 1;
    this.game.updatedAt = Date.now();
    if (!connected && !player.bankrupt && this.game.phase !== "finished") {
      const now = Date.now();
      this.pausedDecisionRemaining = this.game.decisionDeadlineAt
        ? Math.max(0, this.game.decisionDeadlineAt - now)
        : null;
      this.pausedTradeRemaining = this.game.tradeWindow?.deadlineAt
        ? Math.max(0, this.game.tradeWindow.deadlineAt - now)
        : null;
      this.pausedPhase ??=
        this.game.phase === "paused"
          ? (this.game.resumePhase ?? inferResumePhase(this.game))
          : this.game.phase;
      this.game.resumePhase = this.pausedPhase;
      this.game.phase = "paused";
      this.setStatus(
        "reconnecting",
        `${player.name} потерял связь. Ждём 90 секунд.`,
      );
      this.startReconnectTimer();
    } else if (
      connected &&
      this.game.players
        .filter((candidate) => !candidate.bankrupt)
        .every((candidate) => candidate.connected)
    ) {
      if (this.game.phase === "paused" && this.pausedPhase)
        this.game.phase = this.pausedPhase;
      delete this.game.resumePhase;
      const now = Date.now();
      this.game.turnStartedAt = now;
      if (this.pausedDecisionRemaining !== null)
        this.game.decisionDeadlineAt = now + this.pausedDecisionRemaining;
      if (this.game.tradeWindow && this.pausedTradeRemaining !== null)
        this.game.tradeWindow.deadlineAt = now + this.pausedTradeRemaining;
      this.pausedDecisionRemaining = null;
      this.pausedTradeRemaining = null;
      this.pausedPhase = null;
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
      this.setStatus("connected");
    }
    void saveGame(this.game);
    this.broadcast({
      type: "state",
      state: this.game,
      events: [{ type: "snapshot", revision: this.game.revision }],
    });
    this.stateListeners.forEach((listener) =>
      listener(this.game, [{ type: "snapshot", revision: this.game.revision }]),
    );
  }

  private async tickSignals() {
    if (this.stopped || this.busySignals) return;
    this.busySignals = true;
    try {
      const { signals } = await this.pollSignals(this.credentials);
      for (const signal of signals) {
        try {
          if (signal.payload.type === "ready") {
            const existing = this.connections.get(signal.senderId);
            if (
              !existing ||
              ["closed", "failed", "disconnected"].includes(
                existing.connectionState,
              )
            ) {
              await this.createConnection(signal.senderId);
            }
            continue;
          }
          const connection = this.connections.get(signal.senderId);
          if (!connection) continue;
          if (signal.payload.type === "answer") {
            await connection.setRemoteDescription({
              type: "answer",
              sdp: signal.payload.sdp,
            });
            for (const candidate of this.candidateQueues.get(signal.senderId) ??
              []) {
              try {
                await connection.addIceCandidate(candidate);
              } catch {
                // Candidate may belong to an offer superseded during reconnect.
              }
            }
            this.candidateQueues.delete(signal.senderId);
          } else if (signal.payload.type === "candidate") {
            if (connection.remoteDescription)
              await connection.addIceCandidate(signal.payload.candidate);
            else
              this.candidateQueues.set(signal.senderId, [
                ...(this.candidateQueues.get(signal.senderId) ?? []),
                signal.payload.candidate,
              ]);
          }
        } catch {
          // A stale candidate or answer must not discard signals for other peers.
        }
      }
    } catch (error) {
      this.setStatus(
        "reconnecting",
        error instanceof Error ? error.message : undefined,
      );
    } finally {
      this.busySignals = false;
    }
  }

  private async handleChannelMessage(peerId: string, message: ChannelMessage) {
    if (message.type === "snapshot-request") {
      this.sendTo(peerId, {
        type: "state",
        state: this.game,
        events: [{ type: "snapshot", revision: this.game.revision }],
      });
      return;
    }
    if (message.type !== "command") return;
    if (message.command.playerId !== peerId) {
      this.sendTo(peerId, {
        type: "state",
        state: this.game,
        events: [{ type: "snapshot", revision: this.game.revision }],
      });
      return;
    }
    try {
      const result = applyGameCommand(this.game, message.command, cryptoRandom);
      this.reportDiagnostic(
        "game",
        "guest-command-accepted",
        {
          peerId,
          command: message.command.type,
          fromRevision: message.command.expectedRevision,
          toRevision: result.state.revision,
        },
        result.state.revision,
      );
      if (message.command.type !== "send-reaction") {
        this.game = result.state;
        await saveGame(this.game);
      }
      this.broadcast({
        type: "state",
        state: this.game,
        events: result.events,
      });
      this.stateListeners.forEach((listener) =>
        listener(this.game, result.events),
      );
    } catch (error) {
      if (error instanceof EngineError) {
        this.reportDiagnostic(
          "error",
          "guest-command-rejected",
          {
            peerId,
            command: message.command.type,
            message: error.message,
          },
          this.game.revision,
        );
        this.sendTo(peerId, {
          type: "state",
          state: this.game,
          events: [{ type: "snapshot", revision: this.game.revision }],
        });
      }
    }
  }

  private sendTo(peerId: string, message: ChannelMessage) {
    const channel = this.channels.get(peerId);
    if (channel?.readyState === "open") channel.send(JSON.stringify(message));
  }

  private broadcast(message: ChannelMessage) {
    this.channels.forEach((channel) => {
      if (channel.readyState === "open") channel.send(JSON.stringify(message));
    });
  }

  async sendCommand(command: GameCommand): Promise<void> {
    const result = applyGameCommand(this.game, command, cryptoRandom);
    this.reportDiagnostic(
      "game",
      "host-command-accepted",
      {
        command: command.type,
        fromRevision: command.expectedRevision,
        toRevision: result.state.revision,
      },
      result.state.revision,
    );
    if (command.type !== "send-reaction") {
      this.game = result.state;
      await saveGame(this.game);
    }
    this.broadcast({ type: "state", state: this.game, events: result.events });
    this.stateListeners.forEach((listener) =>
      listener(this.game, result.events),
    );
  }

  async requestSnapshot(): Promise<void> {
    this.stateListeners.forEach((listener) =>
      listener(this.game, [{ type: "snapshot", revision: this.game.revision }]),
    );
  }

  private startReconnectTimer() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.setStatus(
        "failed",
        "Игрок не вернулся. Хост может подождать ещё или завершить партию.",
      );
    }, 90_000);
  }

  extendReconnectWait(): void {
    if (this.game.phase !== "paused") return;
    this.setStatus("reconnecting", "Ждём игроков ещё 90 секунд.");
    this.startReconnectTimer();
  }

  async finishDisconnectedGame(): Promise<void> {
    if (this.game.phase !== "paused") return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const next = structuredClone(this.game);
    const contenders = next.players.filter((player) => !player.bankrupt);
    const winner = contenders.reduce((best, player) =>
      calculateNetWorth(next, player.id) > calculateNetWorth(next, best.id)
        ? player
        : best,
    );
    next.revision += 1;
    next.updatedAt = Date.now();
    next.phase = "finished";
    next.winnerId = winner.id;
    next.log.push({
      id: crypto.randomUUID(),
      revision: next.revision,
      tone: "special",
      text: `Партия завершена после разрыва связи. Побеждает ${winner.name}.`,
    });
    this.game = next;
    const events: GameEvent[] = [
      { type: "game-finished", winnerId: winner.id },
      { type: "snapshot", revision: next.revision },
    ];
    await saveGame(next);
    this.broadcast({ type: "state", state: next, events });
    this.stateListeners.forEach((listener) => listener(next, events));
  }

  close(): void {
    this.stopped = true;
    if (this.peerPoll) clearInterval(this.peerPoll);
    if (this.signalPoll) clearInterval(this.signalPoll);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.disconnectTimers.forEach((timer) => clearTimeout(timer));
    this.disconnectTimers.clear();
    this.negotiationTimers.forEach((timer) => clearTimeout(timer));
    this.negotiationTimers.clear();
    this.retryAt.clear();
    this.channels.forEach((channel) => channel.close());
    this.connections.forEach((connection) => connection.close());
    this.channels.clear();
    this.connections.clear();
    this.setStatus("offline");
  }
}

export class GuestP2PTransport extends BaseP2PTransport {
  private connection: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private signalPoll?: ReturnType<typeof setInterval>;
  private candidateQueue: RTCIceCandidateInit[] = [];
  private busy = false;
  private failureTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly credentials: RoomCredentials,
    private readonly hostId: string,
  ) {
    super(credentials);
    this.reportDiagnostic("transport", "guest-created", {
      hostId,
      userAgent: navigator.userAgent.slice(0, 250),
    });
    void this.sendSignal(this.credentials, this.hostId, { type: "ready" });
    void this.tickSignals();
    this.signalPoll = setInterval(() => void this.tickSignals(), 700);
  }

  private async tickSignals() {
    if (this.stopped || this.busy) return;
    this.busy = true;
    try {
      const { signals } = await this.pollSignals(this.credentials);
      for (const signal of signals.filter(
        (item) => item.senderId === this.hostId,
      )) {
        try {
          await this.handleSignal(signal.payload);
        } catch {
          this.setStatus(
            "reconnecting",
            "Получен устаревший WebRTC-сигнал. Повторяем подключение.",
          );
        }
      }
    } catch (error) {
      this.setStatus(
        "reconnecting",
        error instanceof Error ? error.message : undefined,
      );
    } finally {
      this.busy = false;
    }
  }

  private async handleSignal(payload: SignalPayload) {
    if (payload.type === "offer") {
      this.reportDiagnostic("signaling", "offer-processing", {
        previousState: this.connection?.connectionState ?? "none",
      });
      const previousConnection = this.connection;
      this.connection = null;
      this.channel = null;
      previousConnection?.close();
      const connection = new RTCPeerConnection(
        await this.getIceConfig(this.credentials),
      );
      this.connection = connection;
      connection.ondatachannel = (event) => this.bindChannel(event.channel);
      connection.onicecandidate = (event) => {
        if (event.candidate)
          void this.sendSignal(this.credentials, this.hostId, {
            type: "candidate",
            candidate: candidatePayload(event.candidate),
          });
      };
      connection.onconnectionstatechange = () => {
        if (this.connection !== connection) return;
        this.reportDiagnostic("transport", "host-connection-state", {
          connectionState: connection.connectionState,
          iceConnectionState: connection.iceConnectionState,
          signalingState: connection.signalingState,
        });
        if (connection.connectionState === "connected") {
          if (this.failureTimer) clearTimeout(this.failureTimer);
          this.failureTimer = undefined;
          this.setStatus("connected");
        }
        if (connection.connectionState === "disconnected") {
          this.failureTimer ??= setTimeout(() => {
            this.failureTimer = undefined;
            if (connection.connectionState !== "connected")
              this.setStatus(
                "reconnecting",
                "Связь с хостом потеряна. Пытаемся вернуться.",
              );
          }, 8_000);
        }
        if (connection.connectionState === "failed") {
          this.setStatus(
            "reconnecting",
            "Связь с хостом потеряна. Ждём 90 секунд.",
          );
          if (this.failureTimer) clearTimeout(this.failureTimer);
          this.failureTimer = setTimeout(() => {
            this.failureTimer = undefined;
            this.setStatus("failed", "Хост не вернулся в комнату.");
          }, 90_000);
        }
      };
      await connection.setRemoteDescription({
        type: "offer",
        sdp: payload.sdp,
      });
      for (const candidate of this.candidateQueue) {
        try {
          await connection.addIceCandidate(candidate);
        } catch {
          // Candidate may belong to an offer superseded during reconnect.
        }
      }
      this.candidateQueue = [];
      const answer = await connection.createAnswer();
      await connection.setLocalDescription(answer);
      await this.sendSignal(this.credentials, this.hostId, {
        type: "answer",
        sdp: answer.sdp ?? "",
      });
    } else if (payload.type === "candidate") {
      if (this.connection?.remoteDescription)
        await this.connection.addIceCandidate(payload.candidate);
      else this.candidateQueue.push(payload.candidate);
    }
  }

  private bindChannel(channel: RTCDataChannel) {
    this.channel = channel;
    channel.onopen = () => {
      this.reportDiagnostic("channel", "channel-open", {
        readyState: channel.readyState,
      });
      this.setStatus("connected");
      channel.send(
        JSON.stringify({ type: "snapshot-request" } satisfies ChannelMessage),
      );
    };
    channel.onmessage = (event) => {
      try {
        const message = parseChannelMessage(String(event.data));
        if (message.type === "state") {
          this.reportDiagnostic(
            "game",
            "state-received",
            {
              phase: message.state.phase,
              eventTypes: message.events.map((item) => item.type).join(","),
            },
            message.state.revision,
          );
          this.stateListeners.forEach((listener) =>
            listener(message.state, message.events),
          );
        }
      } catch {
        this.reportDiagnostic("error", "invalid-host-message");
        this.setStatus("failed", "Хост прислал повреждённое состояние партии.");
      }
    };
    channel.onclose = () => {
      if (this.channel === channel)
        this.reportDiagnostic("channel", "channel-close", {
          readyState: channel.readyState,
        });
      if (this.channel === channel)
        this.setStatus("reconnecting", "Канал закрылся. Пытаемся вернуться.");
    };
  }

  async sendCommand(command: GameCommand): Promise<void> {
    if (this.channel?.readyState !== "open")
      throw new Error("Связь с хостом ещё не готова.");
    this.reportDiagnostic(
      "game",
      "command-sent",
      {
        command: command.type,
        expectedRevision: command.expectedRevision,
      },
      command.expectedRevision,
    );
    this.channel.send(
      JSON.stringify({ type: "command", command } satisfies ChannelMessage),
    );
  }

  async requestSnapshot(): Promise<void> {
    if (this.channel?.readyState === "open")
      this.channel.send(
        JSON.stringify({ type: "snapshot-request" } satisfies ChannelMessage),
      );
  }

  close(): void {
    this.stopped = true;
    if (this.signalPoll) clearInterval(this.signalPoll);
    if (this.failureTimer) clearTimeout(this.failureTimer);
    this.channel?.close();
    this.connection?.close();
    this.setStatus("offline");
  }
}
