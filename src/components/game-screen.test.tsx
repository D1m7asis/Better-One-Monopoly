import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createGame, defaultConfig } from "@/game/engine";
import { LocalTransport } from "@/network/local-transport";
import type { PlayerSetup } from "@/game/types";
import type { ActiveSession } from "./game-app";
import { GameScreen } from "./game-screen";

const players: PlayerSetup[] = [
  { id: "p1", name: "Скуф", token: "🛼", color: "#d8ff3e" },
  { id: "p2", name: "Жмых", token: "🦆", color: "#58b9ff" },
];

afterEach(cleanup);

describe("GameScreen debt controls", () => {
  it("keeps owned assets manageable when debt was caused by a card", () => {
    const game = createGame(defaultConfig(2, "full"), players);
    game.players[0].cash = -53;
    game.assets["fridge-park"].ownerId = "p1";
    game.phase = "debt";
    game.pendingDebt = { playerId: "p1", creditorId: null, amount: 100 };
    const session: ActiveSession = {
      transport: new LocalTransport(game),
      selfPlayerId: "p1",
      local: true,
      role: "local",
    };

    render(
      <GameScreen
        game={game}
        events={[
          {
            type: "card-drawn",
            playerId: "p1",
            cardId: "community-insurance",
          },
        ]}
        session={session}
        error={null}
        setError={() => undefined}
        onLeave={() => undefined}
      />,
    );

    const ownedAssets = document.querySelector<HTMLElement>(".owned-mini-list");
    expect(ownedAssets).not.toBeNull();
    fireEvent.click(
      within(ownedAssets!).getByRole("button", {
        name: /парк у холодильника/i,
      }),
    );

    expect(screen.queryByText("Страховка от кринжа")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Заложить за 130К" }),
    ).toBeEnabled();
  });
});

describe("GameScreen board ownership", () => {
  it("renders the house price in the asset card, buildings and one band for adjacent holdings", () => {
    const game = createGame(defaultConfig(2, "full"), players);
    game.assets["cat-coworking"].ownerId = "p1";
    game.assets["cat-coworking"].buildings = 2;
    game.assets["deadline-square"].ownerId = "p1";
    const session: ActiveSession = {
      transport: new LocalTransport(game),
      selfPlayerId: "p1",
      local: true,
      role: "local",
    };

    render(
      <GameScreen
        game={game}
        events={[]}
        session={session}
        error={null}
        setError={() => undefined}
        onLeave={() => undefined}
      />,
    );

    expect(document.querySelector(".house-price")).not.toBeInTheDocument();
    fireEvent.click(
      document.querySelector<HTMLElement>(
        '.board-cell[title="Коворкинг у кота"]',
      )!,
    );
    expect(screen.getByText("Цена домика")).toBeInTheDocument();
    expect(screen.getByText("🏠 50К")).toBeInTheDocument();
    expect(screen.getByLabelText("Построек: 2")).toBeInTheDocument();
    expect(document.querySelectorAll(".ownership-band--bottom")).toHaveLength(
      1,
    );
  });

  it("splits an ownership band when only one adjacent asset is mortgaged", () => {
    const game = createGame(defaultConfig(2, "full"), players);
    game.assets["garage-stream"].ownerId = "p1";
    game.assets["shawarma-hub"].ownerId = "p1";
    game.assets["garage-stream"].mortgaged = true;
    const session: ActiveSession = {
      transport: new LocalTransport(game),
      selfPlayerId: "p1",
      local: true,
      role: "local",
    };

    render(
      <GameScreen
        game={game}
        events={[]}
        session={session}
        error={null}
        setError={() => undefined}
        onLeave={() => undefined}
      />,
    );

    const bands = document.querySelectorAll(".ownership-band--bottom");
    expect(bands).toHaveLength(2);
    expect(
      document.querySelectorAll(".ownership-band.has-mortgage"),
    ).toHaveLength(1);
  });
});

describe("GameScreen bot controls", () => {
  it("does not offer human controls for a bot trade response", () => {
    const game = createGame(defaultConfig(2, "full"), [
      players[0],
      { ...players[1], isBot: true },
    ]);
    game.tradeWindow = {
      initiatorId: "p1",
      stage: "awaiting-response",
      deadlineAt: Date.now() + 60_000,
      resumeRemainingMs: 10_000,
    };
    game.pendingTrade = {
      id: "trade-bot",
      fromPlayerId: "p1",
      toPlayerId: "p2",
      offeredCash: 100,
      requestedCash: 0,
      offeredTileIds: [],
      requestedTileIds: [],
    };
    render(
      <GameScreen
        game={game}
        events={[]}
        session={{
          transport: new LocalTransport(game),
          selfPlayerId: "p1",
          local: true,
          role: "local",
        }}
        error={null}
        setError={() => undefined}
        onLeave={() => undefined}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "По рукам" }),
    ).not.toBeInTheDocument();
  });
});
