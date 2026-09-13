import type { GameState } from "./types";

const DATABASE = "kalost-city";
const STORE = "games";

const normalizeState = (state: GameState): GameState => {
  if (state.tradeWindow === undefined) state.tradeWindow = null;
  if (state.tradePauseUsed === undefined) state.tradePauseUsed = false;
  if (state.decisionDeadlineAt === undefined) {
    const running = !["debt", "paused", "finished"].includes(state.phase);
    state.decisionDeadlineAt =
      running && state.config.turnDurationSeconds !== null
        ? Date.now() +
          (state.phase === "awaiting-roll"
            ? (state.config.turnDurationSeconds ?? 90)
            : 30) *
            1000
        : null;
  }
  return state;
};

const openDatabase = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE))
        request.result.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export async function saveGame(state: GameState): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).put(state);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
  database.close();
}

export async function loadGame(id: string): Promise<GameState | null> {
  if (typeof indexedDB === "undefined") return null;
  const database = await openDatabase();
  const state = await new Promise<GameState | null>((resolve, reject) => {
    const request = database
      .transaction(STORE, "readonly")
      .objectStore(STORE)
      .get(id);
    request.onsuccess = () =>
      resolve(
        request.result ? normalizeState(request.result as GameState) : null,
      );
    request.onerror = () => reject(request.error);
  });
  database.close();
  return state;
}

export async function loadSavedGames(): Promise<GameState[]> {
  if (typeof indexedDB === "undefined") return [];
  const database = await openDatabase();
  const games = await new Promise<GameState[]>((resolve, reject) => {
    const request = database
      .transaction(STORE, "readonly")
      .objectStore(STORE)
      .getAll();
    request.onsuccess = () =>
      resolve((request.result as GameState[]).map(normalizeState));
    request.onerror = () => reject(request.error);
  });
  database.close();
  return games.sort((left, right) => right.updatedAt - left.updatedAt);
}

export async function deleteSavedGame(id: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
  database.close();
}
