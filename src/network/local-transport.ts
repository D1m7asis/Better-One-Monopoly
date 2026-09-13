import { applyGameCommand } from "@/game/engine";
import { cryptoRandom } from "@/game/random";
import { saveGame } from "@/game/persistence";
import type {
  ConnectionState,
  GameCommand,
  GameEvent,
  GameState,
  RandomSource,
  Transport,
} from "@/game/types";

type Listener = (state: GameState, events: GameEvent[]) => void;

export class LocalTransport implements Transport {
  readonly connectionState: ConnectionState = "connected";
  private listeners = new Set<Listener>();

  constructor(
    private state: GameState,
    private readonly random: RandomSource = cryptoRandom,
  ) {}

  async sendCommand(command: GameCommand): Promise<void> {
    const result = applyGameCommand(this.state, command, this.random);
    this.state = result.state;
    await saveGame(this.state);
    this.listeners.forEach((listener) => listener(this.state, result.events));
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state, [{ type: "snapshot", revision: this.state.revision }]);
    return () => this.listeners.delete(listener);
  }

  async requestSnapshot(): Promise<void> {
    this.listeners.forEach((listener) =>
      listener(this.state, [
        { type: "snapshot", revision: this.state.revision },
      ]),
    );
  }

  close(): void {
    this.listeners.clear();
  }
}
