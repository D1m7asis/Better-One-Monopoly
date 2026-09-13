export type CardEffect =
  | { kind: "cash"; amount: number }
  | { kind: "move-to"; position: number }
  | { kind: "move-by"; amount: number }
  | { kind: "go-to-jail" }
  | { kind: "jail-free" }
  | { kind: "pay-all"; amount: number }
  | { kind: "collect-all"; amount: number }
  | { kind: "repairs"; perBuilding: number; perHeadquarters: number }
  | { kind: "nearest"; tileKind: "transit" | "utility" };

export interface CardDefinition {
  id: string;
  title: string;
  text: string;
  effect: CardEffect;
}

export const CARDS: Record<string, CardDefinition> = {
  "chance-start": {
    id: "chance-start",
    title: "Алгоритм заметил",
    text: "Перемещайся на старт и получи 200К.",
    effect: { kind: "move-to", position: 0 },
  },
  "chance-jail": {
    id: "chance-jail",
    title: "Слишком громко",
    text: "Отправляйся в тихий бан без выплаты за круг.",
    effect: { kind: "go-to-jail" },
  },
  "chance-back-3": {
    id: "chance-back-3",
    title: "Откатили релиз",
    text: "Вернись на три клетки назад.",
    effect: { kind: "move-by", amount: -3 },
  },
  "chance-next-transit": {
    id: "chance-next-transit",
    title: "Такси отменилось",
    text: "Езжай до ближайшего метро.",
    effect: { kind: "nearest", tileKind: "transit" },
  },
  "chance-next-utility": {
    id: "chance-next-utility",
    title: "Срочно нужен интернет",
    text: "Перемещайся к ближайшей инфраструктуре.",
    effect: { kind: "nearest", tileKind: "utility" },
  },
  "chance-dividend": {
    id: "chance-dividend",
    title: "Пассивный доход",
    text: "Старый мем снова завирусился. Получи 50К.",
    effect: { kind: "cash", amount: 50 },
  },
  "chance-tax": {
    id: "chance-tax",
    title: "Это база",
    text: "Оплати 15К за экспертное мнение.",
    effect: { kind: "cash", amount: -15 },
  },
  "chance-repair": {
    id: "chance-repair",
    title: "Прод упал",
    text: "Заплати 25К за филиал и 100К за штаб-квартиру.",
    effect: { kind: "repairs", perBuilding: 25, perHeadquarters: 100 },
  },
  "chance-pay-all": {
    id: "chance-pay-all",
    title: "Неудачный розыгрыш",
    text: "Раздай каждому игроку по 50К.",
    effect: { kind: "pay-all", amount: 50 },
  },
  "chance-jail-free": {
    id: "chance-jail-free",
    title: "Админ знакомый",
    text: "Сохрани карточку выхода из тихого бана.",
    effect: { kind: "jail-free" },
  },
  "chance-kalost-plaza": {
    id: "chance-kalost-plaza",
    title: "На самый верх",
    text: "Перемещайся в Калость Плаза.",
    effect: { kind: "move-to", position: 39 },
  },
  "chance-shawarma": {
    id: "chance-shawarma",
    title: "Ночной перекус",
    text: "Перемещайся в Шаверма Хаб.",
    effect: { kind: "move-to", position: 3 },
  },
  "chance-collab": {
    id: "chance-collab",
    title: "Удачная коллаба",
    text: "Получи 100К.",
    effect: { kind: "cash", amount: 100 },
  },
  "chance-refund": {
    id: "chance-refund",
    title: "Вернули комиссию",
    text: "Банк признал калость и вернул 20К.",
    effect: { kind: "cash", amount: 20 },
  },
  "chance-boost": {
    id: "chance-boost",
    title: "Внезапный буст",
    text: "Получи 75К за уверенный вид.",
    effect: { kind: "cash", amount: 75 },
  },
  "chance-algorithm": {
    id: "chance-algorithm",
    title: "Теневой бан",
    text: "Потеряй 30К на продвижении.",
    effect: { kind: "cash", amount: -30 },
  },
  "community-start": {
    id: "community-start",
    title: "Город помог",
    text: "Перемещайся на старт и получи 200К.",
    effect: { kind: "move-to", position: 0 },
  },
  "community-bank-error": {
    id: "community-bank-error",
    title: "Ошибка в твою пользу",
    text: "Получишь 200К, пока никто не заметил.",
    effect: { kind: "cash", amount: 200 },
  },
  "community-doctor": {
    id: "community-doctor",
    title: "Психотерапия после чата",
    text: "Оплати 50К.",
    effect: { kind: "cash", amount: -50 },
  },
  "community-sale": {
    id: "community-sale",
    title: "Продал старое кресло",
    text: "Получи 50К.",
    effect: { kind: "cash", amount: 50 },
  },
  "community-birthday": {
    id: "community-birthday",
    title: "День рождения",
    text: "Каждый игрок дарит тебе 10К.",
    effect: { kind: "collect-all", amount: 10 },
  },
  "community-jail": {
    id: "community-jail",
    title: "Модератор пришёл",
    text: "Отправляйся в тихий бан.",
    effect: { kind: "go-to-jail" },
  },
  "community-jail-free": {
    id: "community-jail-free",
    title: "Апелляция принята",
    text: "Сохрани карточку выхода из тихого бана.",
    effect: { kind: "jail-free" },
  },
  "community-consulting": {
    id: "community-consulting",
    title: "Консультация на кухне",
    text: "Получи 25К.",
    effect: { kind: "cash", amount: 25 },
  },
  "community-insurance": {
    id: "community-insurance",
    title: "Страховка от кринжа",
    text: "Оплати 100К.",
    effect: { kind: "cash", amount: -100 },
  },
  "community-inheritance": {
    id: "community-inheritance",
    title: "Нашёл биткоин на флешке",
    text: "Получи 100К.",
    effect: { kind: "cash", amount: 100 },
  },
  "community-repair": {
    id: "community-repair",
    title: "Субботник",
    text: "Заплати 40К за филиал и 115К за штаб-квартиру.",
    effect: { kind: "repairs", perBuilding: 40, perHeadquarters: 115 },
  },
  "community-contest": {
    id: "community-contest",
    title: "Победа в конкурсе аватарок",
    text: "Получи 10К.",
    effect: { kind: "cash", amount: 10 },
  },
  "community-storage": {
    id: "community-storage",
    title: "Облако переполнено",
    text: "Оплати 25К за гигабайт надежды.",
    effect: { kind: "cash", amount: -25 },
  },
  "community-subscription": {
    id: "community-subscription",
    title: "Отменил подписку вовремя",
    text: "Получишь 40К экономии.",
    effect: { kind: "cash", amount: 40 },
  },
  "community-viral": {
    id: "community-viral",
    title: "Завирусилось",
    text: "Получи от каждого игрока по 20К.",
    effect: { kind: "collect-all", amount: 20 },
  },
  "community-snack": {
    id: "community-snack",
    title: "Заказал всем пиццу",
    text: "Раздай каждому игроку по 10К.",
    effect: { kind: "pay-all", amount: 10 },
  },
};
