// Заметки и Сценарии (тикеты 45, 46): даты события по Астане, сроки напоминаний, кто что правит,
// запросы к ИИ (разбор Заметки, Сценарии) и цены Claude для Потолка расходов. Чистые функции — общие для сервера и панели.
import { PLATFORM_NAMES } from "./settings.ts";
import { PLATFORMS, type Person, type Platform } from "./types.ts";

/** Астана — UTC+5. */
const OFFSET_MS = 5 * 3600_000;
const DAY = 86_400_000;

export type NoteLang = "ru" | "kz";
export const NOTE_LANGS: NoteLang[] = ["ru", "kz"];
export const NOTE_LANG_LABEL: Record<NoteLang, string> = { ru: "RU", kz: "KZ" };

/** Пределы Заметки. */
export const NOTE_LIMITS = { text: 2000, remindMin: 0, remindMax: 30, remindDefault: 5, aheadDays: 730 };
/** Шаг «К Заметке?»: Заметки с событием в ближайшие 14 дней. */
export const LINK_WINDOW_DAYS = 14;
/** Хранение: прошедшие Заметки без Видео живут год. */
export const KEEP_DAYS = 365;
/** «Пора снимать» — в 10:00, «в день события» — в 09:00 по Астане. */
export const REMIND_HOUR = 10;
export const TODAY_HOUR = 9;
/** Сколько ждать Сценарии, прежде чем слать «Пора снимать» без них. */
export const SCENARIO_WAIT_MS = 10 * 60_000;

// ---------- даты (событие — день по Астане, «ГГГГ-ММ-ДД»)

const pad = (n: number) => String(n).padStart(2, "0");

/** Сегодняшний день по Астане. */
export function localDay(now: Date): string {
  const t = new Date(now.getTime() + OFFSET_MS);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

const dayMs = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
export const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && fmtDayIso(dayMs(v)) === v;
const fmtDayIso = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
export const addDays = (day: string, n: number) => fmtDayIso(dayMs(day) + n * DAY);

/** Дней от сегодня (по Астане) до события: 0 — сегодня, отрицательное — прошло. */
export function daysUntil(day: string, now: Date): number {
  return Math.round((dayMs(day) - dayMs(localDay(now))) / DAY);
}

/** Момент «day в hour:00 по Астане». */
export const atLocal = (day: string, hour: number) => new Date(dayMs(day) + hour * 3600_000 - OFFSET_MS);

const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

/** «30.12», с годом — если не этот год. */
export function fmtDay(day: string, now?: Date): string {
  const s = `${day.slice(8, 10)}.${day.slice(5, 7)}`;
  return now && day.slice(0, 4) !== localDay(now).slice(0, 4) ? `${s}.${day.slice(0, 4)}` : s;
}
export const weekday = (day: string) => WEEKDAYS[new Date(dayMs(day)).getUTCDay()]!;
export const monthShort = (day: string) => MONTHS[+day.slice(5, 7) - 1]!;

/** «сегодня», «завтра», «через 7 дней», «прошла». */
export function untilLabel(day: string, now: Date): string {
  const n = daysUntil(day, now);
  if (n < 0) return "прошла";
  if (n === 0) return "сегодня";
  if (n === 1) return "завтра";
  return `через ${n} ${plural(n, "день", "дня", "дней")}`;
}

export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

/**
 * Дата события из короткого ответа человека: «30.12», «30.12.2026», «завтра», «через неделю», «через 3 дня».
 * Без года — ближайшая такая дата не в прошлом. null — не понял.
 */
export function parseEventDay(text: string, now: Date): string | null {
  const s = text.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").replace(/[.!]+$/, "");
  const today = localDay(now);
  const rel: Record<string, number> = { сегодня: 0, завтра: 1, послезавтра: 2 };
  if (s in rel) return addDays(today, rel[s]!);
  const words: Record<string, number> = { одну: 1, один: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10 };
  const thr = /^через (?:(\d{1,3}|[а-я]+) )?(день|дня|дней|неделю|недели|недель|месяц|месяца|месяцев)$/.exec(s);
  if (thr) {
    const n = thr[1] ? (/^\d+$/.test(thr[1]) ? Number(thr[1]) : words[thr[1]]) : 1;
    if (!n) return null;
    const unit = thr[2]!;
    if (unit.startsWith("ден") || unit.startsWith("дн") || unit === "день") return addDays(today, n);
    if (unit.startsWith("недел")) return addDays(today, 7 * n);
    const d = new Date(dayMs(today));
    d.setUTCMonth(d.getUTCMonth() + n);
    return fmtDayIso(d.getTime());
  }
  const dm = /^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2}|\d{4}))?$/.exec(s);
  if (dm) {
    const d = Number(dm[1]);
    const m = Number(dm[2]);
    let y = dm[3] ? Number(dm[3].length === 2 ? `20${dm[3]}` : dm[3]) : Number(today.slice(0, 4));
    let day = `${y}-${pad(m)}-${pad(d)}`;
    if (!isDay(day)) return null;
    if (!dm[3] && day < today) {
      y += 1;
      day = `${y}-${pad(m)}-${pad(d)}`;
      if (!isDay(day)) return null;
    }
    return day;
  }
  if (isDay(s)) return s;
  return null;
}

// ---------- статус и права

export type NoteStatus = "ahead" | "past";
export const noteStatus = (day: string, now: Date): NoteStatus => (daysUntil(day, now) >= 0 ? "ahead" : "past");
export const NOTE_STATUS_LABEL: Record<NoteStatus, string> = { ahead: "Впереди", past: "Прошла" };

/** Править и удалять Заметку: автор или любой Админ. Видят все. */
export const canEditNote = (actor: Person, note: { authorId: number }) => actor.role === "admin" || note.authorId === actor.id;

/** Когда напомнить «Пора снимать»: за N дней в 10:00; если это уже прошло — сразу. */
export const remindAt = (day: string, days: number) => atLocal(addDays(day, -days), REMIND_HOUR);

/** Метка «напоминание для этой даты и срока отправлено»: при смене даты или срока напоминание придёт заново. */
export const remindKey = (day: string, days: number) => `${day}:${days}`;

/** Удалять ли Заметку по сроку: прошла больше года назад и к ней не привязано Видео. */
export const expired = (day: string, now: Date, videos: number) => videos === 0 && daysUntil(day, now) < -KEEP_DAYS;

export function normalizeRemindDays(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < NOTE_LIMITS.remindMin || n > NOTE_LIMITS.remindMax) {
    throw new NoteError(`За сколько дней напомнить: целое число от ${NOTE_LIMITS.remindMin} до ${NOTE_LIMITS.remindMax}`);
  }
  return n;
}

export function normalizeNoteText(v: unknown): string {
  const s = typeof v === "string" ? v.trim().replace(/\r\n/g, "\n") : "";
  if (!s) throw new NoteError("Напиши, что за событие");
  if (s.length > NOTE_LIMITS.text) throw new NoteError(`Заметка — не длиннее ${NOTE_LIMITS.text} символов`);
  return s;
}

/** Дата события: не в прошлом и не дальше двух лет. */
export function normalizeEventDay(v: unknown, now: Date, { allowPast = false } = {}): string {
  if (!isDay(v)) throw new NoteError("Укажи дату события");
  const n = daysUntil(v, now);
  if (n < 0 && !allowPast) throw new NoteError("Дата события уже прошла");
  if (n > NOTE_LIMITS.aheadDays) throw new NoteError("Дата события — не дальше двух лет");
  return v;
}

export class NoteError extends Error {}

// ---------- Сценарии

export type ScenarioStatus = "new" | "work" | "done" | "rejected";
export const SCENARIO_STATUSES: ScenarioStatus[] = ["new", "work", "done", "rejected"];
export const SCENARIO_STATUS_LABEL: Record<ScenarioStatus, string> = { new: "Новая", work: "В работе", done: "Снято", rejected: "Не подходит" };
export type ScenarioSource = "note" | "digest" | "hit";

export type Scenario = {
  title: string;
  hook: string;
  shots: string[];
  voiceover: string;
  durationSec: number;
  platforms: Platform[];
  /** Номера чужих роликов, на которые опирается (только Подборка идей). */
  basedOn?: number[];
};

/** Сценарий текстом — для «Скопировать». */
export function scenarioText(s: Scenario): string {
  return [
    s.title,
    `Зацепка (первые 3 с): ${s.hook}`,
    `Что снимать:\n${s.shots.map((x, i) => `${i + 1}. ${x}`).join("\n")}`,
    `Текст за кадром: ${s.voiceover}`,
    `≈ ${s.durationSec} с · ${s.platforms.map((p) => PLATFORM_NAMES[p]).join(" · ")}`,
  ].join("\n\n");
}

export const COMPANY =
  "Hartmann Kazakhstan (сайт hartmann.kz) — с 2007 года дистрибьютор оборудования для автосервисов и СТО: продаёт, ставит и обслуживает оборудование, а не ремонтирует машины. " +
  "Ассортимент — 2 000+ позиций: диагностические автосканеры (легковые, грузовые, спецтехника), мотор-тестеры и осциллографы, программаторы ЭБУ и чип-тюнинг, " +
  "тестеры и зарядные для АКБ, стенды для чистки форсунок и Common Rail, установки для замены антифриза и масла в АКПП, для заправки кондиционеров, " +
  "шиномонтаж, балансировка, сход-развал, подъёмники, компрессоры, кузовное оборудование. Шоурумы и склады в Алматы, Астане и Шымкенте; главный офис, склад и шоурум — Алматы. " +
  "Покупатели — владельцы и мастера СТО, автосервисы, дилерские центры, грузовые сервисы.";

/** Постоянные факты компании с hartmann.kz (декабрь 2026) — можно использовать в Сценариях дословно. */
export const COMPANY_FACTS = [
  "Постоянные факты компании — можно упоминать дословно, если к месту (не обязательно):",
  "— с 2007 года на рынке, более 30 000 клиентов, 190 поставщиков по прямым контрактам;",
  "— официальный дистрибьютор или дилер Launch, Autel, TEXA, Jaltest, Thinkcar, Magicmotorsport, Nordberg, Sivik, ТехноВектор, EngineDance;",
  "— подбор оборудования под пост и бюджет, КП и счёт в день обращения; монтаж, пусконаладка и обучение мастеров;",
  "— гарантия от 12 месяцев, сервис, ежегодная калибровка, свой склад запчастей;",
  "— доставка по Казахстану, бесплатно при заказе от 2 000 000 ₸;",
  "— рассрочка и кредит на Kaspi.kz до 24 месяцев без первоначального взноса, кредит на Halyk Market до 6 000 000 ₸;",
  "— 5-дневный курс по диагностике электронных систем в Алматы, бесплатно при покупке диагностического оборудования от 3 000 000 ₸;",
  "— готовые комплекты: диагностический пост, шиномонтаж, развал-схождение, автосервис под ключ.",
  "Цены конкретных товаров и телефоны не называй.",
].join("\n");

/** Где и чем снимают (тикет 46, со слов пользователя и по Instagram @hartmann.kz). */
export const SHOOTING = [
  "Съёмка — в магазине-офисе в Алматы: торговый зал с белыми стеклянными витринами с подсветкой, синий выставочный стол с баннером HARTMANN.KZ, " +
    "перфорированная стена с инструментом, стеллажи с коробками, рабочие столы менеджеров, диван для клиентов, большие окна на улицу.",
  "Что физически стоит в офисе (только это можно ставить в кадр):\n" +
    "— витрины с диагностическими сканерами и планшетами (Launch, Autel, Thinkcar, ANCEL и др.), адаптерами VCI, программаторами ЭБУ, толщиномерами, тестерами тормозной жидкости, эндоскопами;\n" +
    "— на синем столе — ряд стендов Launch для ультразвуковой чистки и проверки форсунок, дымогенераторы для поиска утечек;\n" +
    "— установки для заправки кондиционеров (Expert Way, TEXA 705R, Гаражах V300 и V600);\n" +
    "— установка для промывки системы охлаждения (замены антифриза) Техстенд РС 1100, установка для замены масла в АКПП Гаражах;\n" +
    "— шиномонтажный станок Sivik КС-300 и балансировочный станок Sivik «Старт» (без колёс на машине);\n" +
    "— 3D-стенд сход-развала Expert Way (балка с камерами, монитор, мишени) — стоит у стены, без машины;\n" +
    "— станок для проточки тормозных дисков Aomai, споттер Nordberg для кузовного ремонта, воздушный компрессор;\n" +
    "— стена с пистолетами для подкачки шин, манометрами и пневмоинструментом; коробки Nordberg, FCAR.",
  "Подъёмников, машин внутри, машины на стенде и ремонтной зоны в офисе НЕТ — не ставь их в кадр. Работу оборудования показывай " +
    "без машины: экран, панель, кнопки, детали крупно; если Заметка о подъёмнике — каталог, коробка, фото на экране или разговор.",
  "Стенды для форсунок стоят в офисе, но НЕ запускаются: в кадре нет распыла, жидкости в колбах и работающего стенда. " +
    "Можно показать сам стенд выключенным, его панель, пустые колбы, форсунку в руке, рассказ менеджера.",
  "Снимают сами сотрудники на телефон: менеджеры в обычной одежде, без актёров, грима, дронов и сложного монтажа. Машина возможна только на улице у входа или за окном.",
].join("\n");

/** Что заходит у аудитории (Instagram @hartmann.kz, декабрь 2026). */
export const WHAT_WORKS = [
  "Лучше всего заходят короткие юмористические сценки из жизни автосервиса с участием сотрудников: «механик 1990 vs механик 2026», " +
    "«клиент: я сразу знал, что сломалось — спустя два часа», «если бы оборудование было в ресторане», «случай на диагностике». " +
    "Шутка понятна мастеру СТО, а сканер или стенд — естественная часть сюжета.",
  "Хорошо работают крупные надписи на экране в первой секунде (жёлтые или белые, 2–5 слов) и вопрос к зрителю в подписи.",
  "Обзор оборудования — руки крупно, экран сканера, одна главная выгода; без длинных перечислений характеристик.",
].join("\n");

export const SCENARIO_SYSTEM = [
  `Ты — сценарист коротких вертикальных видео (15–45 секунд) для Instagram, TikTok и YouTube Shorts. ${COMPANY}`,
  COMPANY_FACTS,
  SHOOTING,
  WHAT_WORKS,
  "Пишешь готовые к съёмке Сценарии: название, зацепка на первые 3 секунды, план кадров (что снимать, 3–6 пунктов), текст за кадром, длина в секундах, Площадки.",
  "Факты из Заметки — условия, цифры, проценты, сроки, партнёров, адреса — бери ДОСЛОВНО, ничего не округляй и не добавляй от себя. Чего нет в Заметке и в постоянных фактах компании, не выдумывай: никаких цен, скидок, телефонов и обещаний сверх написанного.",
  "Город в кадре и в тексте называй только если он есть в Заметке; иначе говори обо всех трёх городах или не упоминай город.",
  "Три Сценария должны заметно отличаться подачей: один — юмористическая сценка, один — цифры и условия крупно на экране, один — живой разговор менеджера с клиентом или обзор оборудования.",
  "Текст за кадром — короткий, разговорный, 1–3 предложения.",
].join("\n");

const NOTE_LANG_RULE: Record<NoteLang, string> = {
  ru: "Пиши на русском языке.",
  kz: "Пиши на казахском языке (қазақ тілі, кириллица); название тоже по-казахски.",
};

export type ScenarioRequest = {
  note: { text: string; day: string; language: NoteLang };
  today: string;
  /** Уже написанные к этой Заметке — новые должны быть другими. */
  existing: { title: string; hook: string }[];
  /** «Не подходит» (последние 20, все источники) — так не делать. */
  rejected: { title: string; hook: string }[];
  /** Что было не так в прошлом ответе — для повторного запроса. */
  fix?: string[];
};

export function scenarioPrompt(r: ScenarioRequest): string {
  const parts = [
    `Сегодня ${fmtDay(r.today)}.${r.today.slice(0, 4)}. Событие компании — ${fmtDay(r.note.day)}.${r.note.day.slice(0, 4)} (${weekday(r.note.day)}).`,
    `Заметка о событии (факты — дословно):\n«${r.note.text}»`,
    NOTE_LANG_RULE[r.note.language],
    "Напиши 3 Сценария к этому событию. Площадки — из списка: " + PLATFORMS.filter((p) => p !== "telegram").join(", ") + ".",
  ];
  if (r.existing.length) parts.push(`Уже есть Сценарии (напиши заметно другие):\n${r.existing.map((s) => `— ${s.title}: ${s.hook}`).join("\n")}`);
  if (r.rejected.length) parts.push(`Эти идеи отмечены «Не подходит» — не повторяй их подачу:\n${r.rejected.map((s) => `— ${s.title}: ${s.hook}`).join("\n")}`);
  if (r.fix?.length) parts.push(`Прошлый ответ не годится:\n${r.fix.map((x) => `— ${x}`).join("\n")}\nПерепиши все 3 Сценария с учётом этого.`);
  parts.push(SCENARIO_CHECK);
  return parts.join("\n\n");
}

/** Проверка в конце запроса: модель лучше соблюдает правила, стоящие последними. */
export const SCENARIO_CHECK = [
  "Перед ответом проверь каждый Сценарий:",
  "— снять можно в шоуруме в Алматы, с оборудованием из списка; в зацепке и кадрах НЕТ подъёмника, ямы, ремонтной зоны, машины внутри или на стенде;",
  "— стенд для форсунок в кадре только выключенный: без распыла и жидкости в колбах;",
  "— цифры и условия из Заметки — дословно; ничего не выдумано;",
  "— три Сценария разные по подаче (сценка с юмором, цифры на экране, разговор или обзор).",
].join("\n");

/** Что нельзя снять в шоуруме (тикет 46): ищем в зацепке и кадрах, не в тексте за кадром. */
const NOT_IN_SHOWROOM: { re: RegExp; what: string }[] = [
  { re: /подъ[её]мник/i, what: "подъёмник" },
  { re: /(?:^|[^а-яё])ям[аеуыо](?:[^а-яё]|$)/i, what: "смотровая яма" },
  { re: /ремонтн\S* (?:зон|бокс|цех)/i, what: "ремонтная зона" },
  { re: /машин\S* (?:на стенде|на подъ|в боксе|в зале|в шоуруме|в офисе|заезжа)/i, what: "машина внутри" },
  { re: /(?:под машин|под днищ|колесо на машин)/i, what: "работа с машиной" },
];

/**
 * Стенд для форсунок в офисе не запускают (пользователь, 29.12.2026). Сам стенд, выключенный стенд и пустые колбы — можно.
 * Проверяем каждый кадр отдельно; про другое оборудование запрета нет, поэтому «включённый стенд» считаем только рядом с форсунками.
 */
function runsInjectorStand(shot: string): boolean {
  if (/(?<!без |нет )распыл(?!ител)/i.test(shot)) return true;
  if (!/форсун|колб|стенд\S* launch/i.test(shot)) return false;
  return (
    /(?<!без )жидкост\S* (?:\S+ )?в (?:\S+ )?колб|колб\S* (?:\S+ )?(?:с жидкост|наполн|заполн)/i.test(shot) ||
    /(?<![а-яё]|не )(?:включ|запуск|запущ|работающ)[а-яё]* (?:[^\s.,;:]+ )?стенд/i.test(shot) ||
    /стенд[а-яё]* (?:[^\s.,;:]+ ){0,4}(?<!не )(?:включ|запуск|запущ|работает|работающ)/i.test(shot)
  );
}

/** Нарушения в Сценариях: «Сценарий 2: подъёмник в кадре». Если сама Заметка (или название нашего хита) о подъёмнике — слово «подъёмник» допустимо. */
export function showroomViolations(list: Scenario[], noteText: string, want = 3): string[] {
  const aboutLift = /подъ[её]мник/i.test(noteText);
  const out: string[] = [];
  list.forEach((sc, i) => {
    const seen = [sc.hook, ...sc.shots].join("\n");
    for (const v of NOT_IN_SHOWROOM) {
      if (aboutLift && v.what === "подъёмник") continue;
      if (v.re.test(seen)) out.push(`Сценарий ${i + 1} «${sc.title}»: в кадре ${v.what} — в шоуруме этого нет.`);
    }
    if ([sc.hook, ...sc.shots].some(runsInjectorStand)) out.push(`Сценарий ${i + 1} «${sc.title}»: в кадре работающий стенд для форсунок — в офисе его не запускают, покажи выключенным.`);
  });
  if (list.length < want) out.push(`Сценариев ${list.length}, а нужно ${want}.`);
  return out;
}

export function scenarioSchema() {
  return {
    type: "object",
    properties: {
      scenarios: {
        type: "array",
        items: {
          type: "object",
          properties: {
            title: { type: "string" },
            hook: { type: "string" },
            shots: { type: "array", items: { type: "string" } },
            voiceover: { type: "string" },
            duration_sec: { type: "integer" },
            platforms: { type: "array", items: { type: "string", enum: PLATFORMS.filter((p) => p !== "telegram") } },
          },
          required: ["title", "hook", "shots", "voiceover", "duration_sec", "platforms"],
          additionalProperties: false,
        },
      },
    },
    required: ["scenarios"],
    additionalProperties: false,
  } as const;
}

const clip = (s: unknown, max: number) => {
  const t = String(s ?? "").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
};

/** Ответ ИИ → не больше want Сценариев (лишние отбрасываются, ни одного — ошибка). */
export function parseScenarios(json: unknown, want = 3): Scenario[] {
  const list = (json as { scenarios?: unknown })?.scenarios;
  const out: Scenario[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    const title = clip(x?.title, 120);
    const hook = clip(x?.hook, 400);
    const shots = (Array.isArray(x?.shots) ? x.shots : []).map((s: unknown) => clip(s, 300)).filter(Boolean).slice(0, 8);
    if (!title || !hook || shots.length === 0) continue;
    const dur = Math.round(Number(x?.duration_sec));
    const platforms = PLATFORMS.filter((p) => Array.isArray(x?.platforms) && x.platforms.includes(p));
    out.push({
      title,
      hook,
      shots,
      voiceover: clip(x?.voiceover, 800),
      durationSec: Number.isFinite(dur) ? Math.min(180, Math.max(5, dur)) : 30,
      platforms: platforms.length ? platforms : ["tiktok", "instagram"],
      ...(Array.isArray(x?.based_on) ? { basedOn: [...new Set<number>(x.based_on.map(Number))] } : {}),
    });
    if (out.length === want) break;
  }
  if (out.length === 0) throw new NoteError("ИИ не написал Сценарии");
  return out;
}

// ---------- разбор Заметки: дата события и суть

export type ParsedNote = { text: string; day: string | null; language: NoteLang };

export function parseNotePrompt(raw: string, now: Date): string {
  const today = localDay(now);
  return [
    `Сегодня ${today} (${weekday(today)}), часовой пояс Астаны.`,
    `Сотрудник ${COMPANY.split(" — ")[0]} надиктовал или написал заметку о будущем событии компании:\n«${raw.trim()}»`,
    "Верни:",
    "— event_date: дата события в формате ГГГГ-ММ-ДД (относительные слова «через неделю», «в пятницу», «30-го» считай от сегодняшней даты; если даты нет совсем — пустая строка);",
    "— text: суть события одной-двумя фразами, как запись в календаре. Условия, цифры, проценты, сроки, партнёров и адреса оставь ДОСЛОВНО; убери слова про дату («через неделю») и обращения («запиши», «напомни»). Числа, сказанные словами, пиши цифрами: «ноль ноль двадцать четыре» → «0-0-24»;",
    "— language: ru или kz — на каком языке заметка (казахский — kz).",
  ].join("\n");
}

export function parseNoteSchema() {
  return {
    type: "object",
    properties: {
      event_date: { type: "string" },
      text: { type: "string" },
      language: { type: "string", enum: ["ru", "kz"] },
    },
    required: ["event_date", "text", "language"],
    additionalProperties: false,
  } as const;
}

export function parseNoteResult(json: unknown, raw: string, now: Date): ParsedNote {
  const o = (json ?? {}) as { event_date?: unknown; text?: unknown; language?: unknown };
  const text = clip(o.text, NOTE_LIMITS.text) || clip(raw, NOTE_LIMITS.text);
  let day: string | null = isDay(o.event_date) ? o.event_date : null;
  if (day && (daysUntil(day, now) < 0 || daysUntil(day, now) > NOTE_LIMITS.aheadDays)) day = null;
  return { text, day, language: o.language === "kz" ? "kz" : "ru" };
}

/** Похоже ли на казахский (для заглушки ИИ). */
export const looksKazakh = (s: string) => /[әғқңөұүһі]/i.test(s);

/** Заглушка разбора без ИИ (AI_FAKE=1): дата — словами из начала фразы, суть — остальное. */
export function fakeParseNote(raw: string, now: Date): ParsedNote {
  const s = raw.trim();
  const m = /^(сегодня|завтра|послезавтра|через (?:[^,]+? )?(?:день|дня|дней|неделю|недели|недель|месяц|месяца|месяцев)|\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?)[\s,]+(.*)$/i.exec(s);
  const day = m ? parseEventDay(m[1]!, now) : null;
  const text = (m ? m[2]! : s).replace(/ноль ноль двадцать четыре/gi, "0-0-24");
  return { text: text.charAt(0).toUpperCase() + text.slice(1), day, language: looksKazakh(s) ? "kz" : "ru" };
}

// ---------- цены Claude и Потолок расходов

/** Цены за 1M токенов (вход / выход), сверено с platform.claude.com 23.12.2026. */
export const CLAUDE_PRICES: Record<string, { in: number; out: number }> = {
  "claude-fable-5-2": { in: 8, out: 40 },
  "claude-opus-5-6": { in: 4, out: 20 },
  "claude-sonnet-5-6": { in: 2, out: 10 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
};
/** На 100 % Потолка — эта модель до конца месяца (или своя, если она дешевле). */
export const CAP_FALLBACK = "claude-sonnet-5-6";
export const CAP_WARN = 0.8;

export type Usage = { input_tokens?: number | null; output_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };

/** Стоимость запроса, $: запись в кеш — ×1,25 входа, чтение — ×0,1 (у нас кеша нет, но учёт честный). */
export function claudeCost(model: string, u: Usage): number {
  const p = CLAUDE_PRICES[model] ?? CLAUDE_PRICES["claude-opus-5-6"]!;
  const input = (u.input_tokens ?? 0) + 1.25 * (u.cache_creation_input_tokens ?? 0) + 0.1 * (u.cache_read_input_tokens ?? 0);
  return (input * p.in + (u.output_tokens ?? 0) * p.out) / 1_000_000;
}

/** Какую модель Claude звать: на 100 % Потолка — Sonnet 5.6 (дешёвую свою не трогаем). */
export function cappedModel(model: string, spentUsd: number, capUsd: number): string {
  if (!model.startsWith("claude-") || spentUsd < capUsd) return model;
  const own = CLAUDE_PRICES[model];
  const fb = CLAUDE_PRICES[CAP_FALLBACK]!;
  return own && own.out <= fb.out ? model : CAP_FALLBACK;
}

/** Месяц по Астане: «2026-12». */
export const localMonth = (now: Date) => localDay(now).slice(0, 7);
/** Начало месяца по Астане (UTC). */
export const monthStart = (now: Date) => atLocal(`${localMonth(now)}-01`, 0);

const MONTH_NAMES = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"];
export const monthIn = (month: string) => MONTH_NAMES[+month.slice(5, 7) - 1]!;

export const usd = (n: number) => `$${n.toFixed(2).replace(".", ",")}`;
