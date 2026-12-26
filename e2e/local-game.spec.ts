import { expect, test, type Page } from "@playwright/test";

async function openSetup(page: Page, url = "/", nickname?: string) {
  await page.goto(url);
  if (nickname) await page.getByLabel("Ваш ник").fill(nickname);
  await page
    .getByRole("button", { name: /^(начать|продолжить к приглашению)/i })
    .click();
}

test("starts a two-player local game and rolls dice", async ({ page }) => {
  const runtimeErrors: string[] = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  await openSetup(page);
  await page.getByRole("button", { name: /играть локально/i }).click();
  await expect(page.getByLabel("Игровое поле")).toBeVisible();
  await page.evaluate(() => {
    const values = [0, 1];
    const original = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = ((array: Uint32Array) => {
      if (values.length > 0) {
        array[0] = values.shift()!;
        return array;
      }
      return original(array);
    }) as typeof crypto.getRandomValues;
  });
  await page.getByRole("button", { name: /бросить кубики/i }).click();
  await expect(
    page.locator(".board-cell.has-moving-token .board-token.moving"),
  ).toBeVisible({
    timeout: 2_000,
  });
  await expect(page.locator(".event-log")).not.toContainText("выбросил");
  await expect(page.locator(".board-cell.landed")).toBeVisible({
    timeout: 4_000,
  });
  await expect(page.getByText(/выбросил/).first()).toBeVisible();
  await expect(page.locator(".event-log p.latest")).toHaveCount(1);
  await expect(page.locator(".event-log")).not.toContainText("−1");

  const firstDie = page.locator(".die").first();
  await firstDie.evaluate((element) => {
    element.setAttribute("data-die-instance", "original");
  });
  await page.getByRole("button", { name: /^купить за/i }).click();
  await expect(firstDie).toHaveAttribute("data-die-instance", "original");
  await expect(firstDie).not.toHaveClass(/rolling/);
  expect(runtimeErrors).toEqual([]);
});

test("adds a bot that takes its own turn after the human", async ({ page }) => {
  await openSetup(page);
  await page.getByRole("slider", { name: "Количество ботов" }).fill("1");
  await expect(page.getByText("Бот Борис").first()).toBeVisible();
  await page.getByRole("button", { name: /играть локально/i }).click();
  await expect(page.getByText("Бот Борис · Бот")).toBeVisible();
  await page.evaluate(() => {
    const values = [0, 1, 0, 1];
    const original = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = ((array: Uint32Array) => {
      if (values.length > 0) {
        array[0] = values.shift()!;
        return array;
      }
      return original(array);
    }) as typeof crypto.getRandomValues;
  });
  await page.getByRole("button", { name: /бросить кубики/i }).click();
  await page.getByRole("button", { name: /^купить за/i }).click();
  await page.getByRole("button", { name: /завершить ход/i }).click();
  await expect(page.locator(".event-log")).toContainText("Бот Борис выбросил", {
    timeout: 15_000,
  });
  await expect(page.getByRole("button", { name: "Я на месте" })).toBeVisible({
    timeout: 15_000,
  });
});

test("selects the balanced dice mode before starting a game", async ({
  page,
}) => {
  await openSetup(page);
  await page.getByRole("button", { name: /щадящий/i }).click();
  await expect(page.getByRole("button", { name: /щадящий/i })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: /играть локально/i }).click();
  await expect(page.getByText("⚖️ Щадящие кубики")).toBeVisible();
});

test("starts a network room with one host and a bot seat", async ({ page }) => {
  await openSetup(page);
  await page.getByRole("button", { name: /по сети P2P/i }).click();
  await page.getByRole("slider", { name: "Количество ботов" }).fill("1");
  await page.getByRole("button", { name: "Создать комнату" }).click();
  await expect(
    page.getByRole("button", { name: "Начать сетевую игру" }),
  ).toBeEnabled();
  await expect(page.locator(".room-roster")).toContainText("Бот Борис");
  await page.getByRole("button", { name: "Начать сетевую игру" }).click();
  await expect(page.getByLabel("Игровое поле")).toBeVisible();
  await expect(page.getByText("Бот Борис · Бот")).toBeVisible();
  await expect(page.getByText(/P2P-хост/)).toBeVisible();
  await page.evaluate(() => {
    const values = [0, 1, 0, 1];
    const original = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = ((array: Uint32Array) => {
      if (values.length > 0) {
        array[0] = values.shift()!;
        return array;
      }
      return original(array);
    }) as typeof crypto.getRandomValues;
  });
  await page.getByRole("button", { name: /бросить кубики/i }).click();
  await page.getByRole("button", { name: /^купить за/i }).click();
  await page.getByRole("button", { name: /завершить ход/i }).click();
  await expect(page.locator(".event-log")).toContainText("Бот Борис выбросил", {
    timeout: 15_000,
  });
});

test("shares a bot seat with a joined P2P guest", async ({ browser, page }) => {
  await openSetup(page);
  await page.getByRole("button", { name: /по сети P2P/i }).click();
  await page.getByRole("slider", { name: "Количество игроков" }).fill("3");
  await page.getByRole("slider", { name: "Количество ботов" }).fill("1");
  await page.getByRole("button", { name: /щадящий/i }).click();
  await page.getByRole("button", { name: "Создать комнату" }).click();
  const code = (await page.locator(".room-code strong").textContent())?.trim();
  expect(code).toMatch(/^[A-F0-9]{8}$/);

  const guest = await browser.newPage();
  try {
    await openSetup(guest, "/", "Тестовый гость");
    await guest.getByRole("button", { name: /по сети P2P/i }).click();
    await guest.getByLabel("Код приглашения").fill(code!);
    await guest.getByRole("button", { name: "Войти по коду" }).click();
    await expect(
      page.getByRole("button", { name: "Начать сетевую игру" }),
    ).toBeEnabled({
      timeout: 15_000,
    });
    await page.getByRole("button", { name: "Начать сетевую игру" }).click();
    await expect(guest.getByLabel("Игровое поле")).toBeVisible({
      timeout: 30_000,
    });
    await expect(guest.getByText("Бот Борис · Бот")).toBeVisible();
    await expect(guest.getByText("⚖️ Щадящие кубики")).toBeVisible();
  } finally {
    await guest.close();
  }
});

test("chooses a profile before setup and can randomize the placeholder", async ({
  page,
}) => {
  await page.goto("/");
  const name = page.getByLabel("Ваш ник");
  await expect(name).toHaveValue("");
  const firstSuggestion = await name.getAttribute("placeholder");
  await page.getByRole("button", { name: /случайный ник/i }).click();
  await expect(name).toHaveValue("");
  await expect(name).not.toHaveAttribute("placeholder", firstSuggestion ?? "");
  await name.fill("Мэр Тестов");
  await page.getByRole("button", { name: /^начать/i }).click();
  await expect(page.getByText(/сегодня ты/i)).toContainText("Мэр Тестов");
  await expect(
    page.getByRole("slider", { name: "Количество игроков" }),
  ).toBeVisible();
});

test("opens the rules and plays a turn on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page).toHaveTitle("Better One Monopoly");
  await expect(
    page.getByRole("heading", { name: "Better One Monopoly" }),
  ).toBeInViewport({ ratio: 1 });
  const start = page.getByRole("button", { name: /^начать/i });
  await expect(start).toBeInViewport({ ratio: 1 });
  const help = page.getByRole("button", { name: "Как играть?" });
  await help.click();
  const rules = page.getByRole("dialog", { name: "Как играть" });
  await expect(rules).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(rules).toBeHidden();
  await expect(help).toBeFocused();
  await start.click();
  await page.getByRole("button", { name: /играть локально/i }).click();
  await expect(page.getByLabel("Игровое поле")).toBeInViewport({ ratio: 0.99 });
  const roll = page.getByRole("button", { name: /бросить кубики/i });
  await expect(roll).toBeInViewport({ ratio: 1 });
  await roll.click();
  await expect(page.locator(".event-log")).toContainText("выбросил");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test("recovers from an expired invitation into the online lobby", async ({
  page,
}) => {
  await openSetup(
    page,
    "/?room=DEADBEEF&invite=1234567890abcdef",
    "Гость Тестов",
  );
  await page.getByRole("button", { name: /войти в комнату/i }).click();
  await expect(page.locator(".form-error")).toContainText(/не найдена|уснула/i);
  await page.getByRole("button", { name: "Войти по коду" }).click();
  await expect(page.getByLabel("Код приглашения")).toBeFocused();
  await expect(
    page.getByRole("button", { name: /создать комнату/i }),
  ).toBeVisible();
});

test("uses the double action for an immediate second roll", async ({
  page,
}) => {
  const runtimeErrors: string[] = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  await openSetup(page);
  await page.getByRole("button", { name: /играть локально/i }).click();
  await page.evaluate(() => {
    const values = [1, 1, 2, 3];
    const original = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = ((array: Uint32Array) => {
      if (values.length > 0) {
        array[0] = values.shift()!;
        return array;
      }
      return original(array);
    }) as typeof crypto.getRandomValues;
  });

  await page.getByRole("button", { name: /бросить кубики/i }).click();
  await expect(page.getByText(/выбросил 2 \+ 2/).first()).toBeVisible();
  const reroll = page.getByRole("button", { name: /бросить ещё раз/i });
  await expect(reroll).toBeEnabled({ timeout: 4_000 });
  await page.evaluate(() => {
    const target = window as typeof window & { __secondMovementSeen?: boolean };
    target.__secondMovementSeen = false;
    const observer = new MutationObserver(() => {
      if (document.querySelector(".board-token.moving")) {
        target.__secondMovementSeen = true;
        observer.disconnect();
      }
    });
    observer.observe(document.body, {
      attributes: true,
      childList: true,
      subtree: true,
    });
  });
  await reroll.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as typeof window & { __secondMovementSeen?: boolean })
            .__secondMovementSeen ?? false,
      ),
    )
    .toBe(true);
  await expect(page.locator(".event-log")).not.toContainText("выбросил 3 + 4");
  await expect(page.locator(".board-cell.landed")).toBeVisible({
    timeout: 5_000,
  });
  await expect(page.getByText(/выбросил 3 \+ 4/).first()).toBeVisible({
    timeout: 5_000,
  });
  expect(runtimeErrors).toEqual([]);
});

test("opens display settings and confirms leaving the table", async ({
  page,
}) => {
  await openSetup(page);
  await page.getByRole("button", { name: /играть локально/i }).click();

  await page.getByRole("button", { name: /открыть настройки/i }).click();
  await expect(page.getByRole("dialog", { name: "Настройки" })).toBeVisible();
  await page
    .locator(".range-setting")
    .filter({ hasText: "Масштаб поля" })
    .getByRole("slider")
    .fill("115");
  await page
    .locator(".range-setting")
    .filter({ hasText: "Размер текста" })
    .getByRole("slider")
    .fill("120");
  await page.getByRole("button", { name: /закрыть настройки/i }).click();

  await page.getByRole("button", { name: /вернуться в меню/i }).click();
  await expect(
    page.getByRole("alertdialog", { name: /выйти в меню/i }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Остаться" }).click();
  await expect(page.getByLabel("Игровое поле")).toBeVisible();

  await page.getByRole("button", { name: /вернуться в меню/i }).click();
  await page.getByRole("button", { name: "Выйти в меню", exact: true }).click();
  await expect(page.getByRole("button", { name: /^начать/i })).toBeVisible();
});

test("uses the board to compose a trade and stores a personal alias", async ({
  page,
}) => {
  await openSetup(page);
  await page.getByRole("button", { name: /играть локально/i }).click();
  await page.evaluate(() => {
    const values = [0, 1];
    const original = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = ((array: Uint32Array) => {
      if (values.length) {
        array[0] = values.shift()!;
        return array;
      }
      return original(array);
    }) as typeof crypto.getRandomValues;
  });
  await page.getByRole("button", { name: /бросить кубики/i }).click();
  await page.getByRole("button", { name: /^купить за/i }).click();
  await page.getByRole("button", { name: "Сделка" }).click();

  await expect(page.getByLabel("Собрать сделку")).toBeVisible();
  await expect(page.getByRole("timer")).toHaveAttribute(
    "aria-label",
    /осталось (59|60) секунд/,
  );
  await page.locator(".player-card").filter({ hasText: "Жмых" }).click();
  const offeredTile = page.locator(".board-cell", { hasText: "Шаверма Хаб" });
  await offeredTile.click();
  await expect(offeredTile).toHaveClass(/trade-offered/);
  await expect(page.locator(".dialog-backdrop")).toHaveCount(0);

  await page
    .getByRole("button", { name: /задать псевдоним игроку жмых/i })
    .click();
  await page.getByLabel("Псевдоним для Жмых").fill("Капитан");
  await page.getByLabel("Псевдоним для Жмых").press("Enter");
  await expect(page.getByText("Жмых (Капитан)")).toBeVisible();
  await page.getByRole("button", { name: "Предложить" }).click();
  await expect(page.getByText("Меняемся?")).toBeVisible();
  await expect(offeredTile).toHaveClass(/trade-offered/);
  await expect(page.locator(".dialog-backdrop")).toHaveCount(0);
});

test("plays the turn alert once and exposes its setting", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "Audio", {
      configurable: true,
      value: class {
        currentTime = 0;
        preload = "";
        volume = 1;
        play() {
          const target = window as typeof window & {
            __turnAlertPlays?: number;
          };
          target.__turnAlertPlays = (target.__turnAlertPlays ?? 0) + 1;
          return Promise.resolve();
        }
      },
    });
  });
  await openSetup(page);
  await page.getByRole("button", { name: /играть локально/i }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as typeof window & { __turnAlertPlays?: number })
            .__turnAlertPlays ?? 0,
      ),
    )
    .toBe(1);
  await page.getByRole("button", { name: /открыть настройки/i }).click();
  await expect(
    page.getByRole("switch", { name: /оповещение «ваш ход»/i }),
  ).toHaveAttribute("aria-checked", "true");
});

test("switches to a four-player quick game", async ({ page }) => {
  await openSetup(page);
  await page.getByRole("slider", { name: "Количество игроков" }).fill("4");
  await page.getByRole("button", { name: /быстрый замес/i }).click();
  await page.getByRole("button", { name: "20", exact: true }).click();
  await page.getByRole("button", { name: /играть локально/i }).click();
  await expect(page.getByText("Раунд")).toBeVisible();
  await expect(page.locator(".player-card")).toHaveCount(4);
});

test("starts a six-player local game", async ({ page }) => {
  const runtimeErrors: string[] = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  await openSetup(page);
  await page.getByRole("slider", { name: "Количество игроков" }).fill("6");
  await page.getByRole("button", { name: /играть локально/i }).click();
  await expect(page.getByLabel("Игровое поле")).toBeVisible();
  await expect(page.locator(".player-card")).toHaveCount(6);
  expect(runtimeErrors).toEqual([]);
});

test("shows the configured countdown for the current player", async ({
  page,
}) => {
  await openSetup(page);
  await page.getByRole("button", { name: "60 сек" }).click();
  await page.getByRole("button", { name: /играть локально/i }).click();

  await expect(page.getByRole("timer")).toHaveAttribute(
    "aria-label",
    /осталось (59|60) секунд/,
  );
  await expect(
    page.locator(".player-card.current .player-turn-time"),
  ).toHaveText(/0:(59|60)/);
});

test("starts 30 seconds after landing and auto-sends a purchase to auction", async ({
  page,
}) => {
  test.setTimeout(45_000);
  await openSetup(page);
  await page.getByRole("button", { name: /играть локально/i }).click();
  await page.evaluate(() => {
    const values = [0, 1];
    const original = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = ((array: Uint32Array) => {
      if (values.length) {
        array[0] = values.shift()!;
        return array;
      }
      return original(array);
    }) as typeof crypto.getRandomValues;
  });
  await page.getByRole("button", { name: /бросить кубики/i }).click();
  await expect(page.getByRole("button", { name: /^купить за/i })).toBeEnabled({
    timeout: 5_000,
  });
  await expect(page.getByRole("timer")).toHaveAttribute(
    "aria-label",
    /осталось (29|30) секунд/,
  );
  await expect(page.getByRole("button", { name: "Поставить" })).toBeVisible({
    timeout: 34_000,
  });
});

test("starts a game without a turn timer", async ({ page }) => {
  await openSetup(page);
  await page.getByRole("button", { name: "Без таймера" }).click();
  await page.getByRole("button", { name: /играть локально/i }).click();
  await expect(page.getByRole("timer")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /бросить кубики/i }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Сделка" }).click();
  await expect(page.getByLabel("Собрать сделку")).toBeVisible();
  await expect(page.getByRole("timer")).toHaveCount(0);
});

test("connects two browsers through a P2P room", async ({ page, context }) => {
  const origin = new URL(
    process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3000",
  ).origin;
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin,
  });
  await openSetup(page);
  await page.getByRole("button", { name: /по сети p2p/i }).click();
  await page.getByRole("button", { name: /создать комнату/i }).click();
  await expect(page.getByText("Код комнаты")).toBeVisible();
  await page.getByRole("button", { name: /скопировать ссылку/i }).click();
  await expect(page.getByRole("status")).toHaveText(
    "Ссылка-приглашение скопирована",
  );
  const invite = await page.evaluate(() => navigator.clipboard.readText());

  const guest = await context.newPage();
  const guestErrors: string[] = [];
  guest.on("pageerror", (error) => guestErrors.push(error.message));
  await openSetup(guest, invite, "Жмых");
  await guest.getByRole("button", { name: /войти в комнату/i }).click();
  await expect(page.getByText("Жмых")).toBeVisible();
  await page.getByRole("button", { name: /начать сетевую игру/i }).click();
  await expect(page.getByLabel("Игровое поле")).toBeVisible();
  await expect(guest.getByLabel("Игровое поле")).toBeVisible({
    timeout: 20_000,
  });

  expect(guestErrors).toEqual([]);
  await guest.reload();
  await guest
    .getByRole("button", { name: /продолжить к приглашению/i })
    .click();
  await expect(page.getByText("Ждём игроков: Жмых…")).toBeVisible({
    timeout: 10_000,
  });
  await page.waitForTimeout(300);
  await page.reload();
  await page.getByRole("button", { name: /^начать/i }).click();
  await page
    .getByRole("button", { name: /восстановить сохранённую партию/i })
    .click();
  await expect(page.getByText("Ждём игроков: Жмых…")).toBeVisible();

  await guest.getByRole("button", { name: /вернуться в партию/i }).click();
  await expect(guest.getByLabel("Игровое поле")).toBeVisible({
    timeout: 20_000,
  });
  await expect(
    page.getByRole("button", { name: /бросить кубики/i }),
  ).toBeVisible({ timeout: 20_000 });

  await page.getByRole("button", { name: /бросить кубики/i }).click();
  await expect(guest.getByText(/выбросил/).first()).toBeVisible({
    timeout: 10_000,
  });
});

test("joins a P2P room by invitation code", async ({ page, context }) => {
  await openSetup(page);
  await page.getByRole("button", { name: /по сети p2p/i }).click();
  await page.getByRole("button", { name: /создать комнату/i }).click();
  const roomCode = await page.locator(".room-code strong").innerText();

  const guest = await context.newPage();
  await openSetup(guest, "/", "Жмых");
  await guest.getByRole("button", { name: /по сети p2p/i }).click();
  await guest.getByLabel("Код приглашения").fill(roomCode.toLowerCase());
  await guest.getByRole("button", { name: /войти по коду/i }).click();
  await expect(
    guest.getByRole("heading", { name: /ждём, пока хост начнёт игру/i }),
  ).toBeVisible();
  await expect(guest.locator(".waiting-player")).toHaveCount(2, {
    timeout: 10_000,
  });

  await expect(page.locator(".room-roster .filled")).toHaveCount(2, {
    timeout: 10_000,
  });
  await page.getByRole("button", { name: /начать сетевую игру/i }).click();
  await expect(page.getByLabel("Игровое поле")).toBeVisible();
  await expect(guest.getByLabel("Игровое поле")).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole("button", { name: /бросить кубики/i }).click();
  await expect(guest.getByText(/выбросил/).first()).toBeVisible({
    timeout: 10_000,
  });
});

test("host expires an inactive guest auction decision", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const origin = new URL(
    process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3000",
  ).origin;
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin,
  });
  await openSetup(page);
  await page.getByRole("button", { name: /по сети p2p/i }).click();
  await page.getByRole("button", { name: /создать комнату/i }).click();
  await page.getByRole("button", { name: /скопировать ссылку/i }).click();
  const invite = await page.evaluate(() => navigator.clipboard.readText());
  const guest = await context.newPage();
  await openSetup(guest, invite, "Жмых");
  await guest.getByRole("button", { name: /войти в комнату/i }).click();
  await expect(page.getByText("Жмых")).toBeVisible();
  await page.getByRole("button", { name: /начать сетевую игру/i }).click();
  await expect(guest.getByLabel("Игровое поле")).toBeVisible({
    timeout: 20_000,
  });
  await page.evaluate(() => {
    const values = [0, 1];
    const original = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = ((array: Uint32Array) => {
      if (values.length) {
        array[0] = values.shift()!;
        return array;
      }
      return original(array);
    }) as typeof crypto.getRandomValues;
  });
  await page.getByRole("button", { name: /бросить кубики/i }).click();
  await page.getByRole("button", { name: "На аукцион" }).click();
  await expect(guest.getByRole("button", { name: "Поставить" })).toBeEnabled({
    timeout: 10_000,
  });
  await expect(page.getByRole("button", { name: "Завершить ход" })).toBeEnabled(
    { timeout: 35_000 },
  );
});

test("connects a six-player P2P star", async ({ page, context, browser }) => {
  const origin = new URL(
    process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3000",
  ).origin;
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin,
  });
  await openSetup(page);
  await page.getByRole("button", { name: /по сети p2p/i }).click();
  await page.getByRole("slider", { name: "Количество игроков" }).fill("6");
  await page.getByRole("button", { name: /создать комнату/i }).click();
  await page.getByRole("button", { name: /скопировать ссылку/i }).click();
  const invite = await page.evaluate(() => navigator.clipboard.readText());
  expect(invite).toContain("invite=");
  const guestContexts = [];
  const guests = [];
  for (const name of ["Жмых", "Скуф", "Биба", "Лиса", "Осьминог"]) {
    const guestContext = await browser.newContext();
    guestContexts.push(guestContext);
    const guest = await guestContext.newPage();
    await openSetup(guest, invite, name);
    await guest.getByRole("button", { name: /войти в комнату/i }).click();
    guests.push(guest);
  }
  await expect(page.locator(".room-roster .filled")).toHaveCount(6, {
    timeout: 10_000,
  });
  await page.getByRole("button", { name: /начать сетевую игру/i }).click();
  await expect(page.getByLabel("Игровое поле")).toBeVisible();
  for (const guest of guests)
    await expect(guest.getByLabel("Игровое поле")).toBeVisible({
      timeout: 20_000,
    });
  await Promise.all(guestContexts.map((guestContext) => guestContext.close()));
});

test("keeps the board and main action visible at desktop target sizes", async ({
  page,
}) => {
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    await openSetup(page);
    await page.getByRole("button", { name: /играть локально/i }).click();
    await expect(page.getByLabel("Игровое поле")).toBeVisible();
    await expect(
      page.getByRole("button", { name: /бросить кубики/i }),
    ).toBeVisible();
    await expect(page.getByLabel("Игровое поле")).toBeInViewport({
      ratio: 0.99,
    });
    const metrics = await page.evaluate(() => ({
      height: document.documentElement.scrollHeight,
      viewport: window.innerHeight,
    }));
    expect(metrics.height).toBeLessThanOrEqual(metrics.viewport);
    await page.screenshot({
      path: `test-results/visual-${viewport.width}x${viewport.height}.png`,
      fullPage: true,
    });
  }
});

test("keeps the game accessible below the former width lock", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 720 });
  await openSetup(page);
  await page.getByRole("button", { name: /играть локально/i }).click();
  await expect(page.getByLabel("Игровое поле")).toBeVisible();
  await expect(page.locator(".game-shell")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(
    "Откройте игру на экране шириной от 1280 px",
  );
});
