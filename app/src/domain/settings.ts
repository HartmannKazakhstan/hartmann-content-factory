// Модель Настроек (тикеты 09, 11, 18, 19, 26): значения по умолчанию, проверка ввода, список отличий для
// Журнала действий и полосы «Есть несохранённые изменения». Чистые функции — общие для сервера и панели.
import { PLATFORMS, type Platform } from "./types.ts";

export type Lang = "ru" | "kz" | "both";
export type PublishMethod = "direct" | "buffer";

export type PlatformSettings = {
  enabled: boolean;
  /** Часы выхода «ЧЧ:ММ» по Астане, по возрастанию; пусто — выходит «сейчас» (тикет 09, п. 5). */
  slots: string[];
  language: Lang;
  instruction: string;
  /** Постоянные хештеги, каждый с «#»; добавляются без ИИ. */
  hashtags: string[];
  signature: string;
  method: PublishMethod;
};

export type ReportSettings = {
  daily: { enabled: boolean; time: string };
  weekly: { enabled: boolean; time: string; weekday: number };
  monthly: { enabled: boolean; time: string };
  /** Сбор цифр каждую ночь (тикет 36). */
  collect: boolean;
  /** Подписчики TikTok: снимок открытого профиля через Apify, платно (~$0,003 в сутки). */
  tiktokFollowers: boolean;
  /** Порог «Залетело»: во сколько раз просмотры выше медианы (тикет 18). */
  viralFactor: number;
};

/** Тема: фразы (ищутся первыми), слова поиска RU / KZ / EN и хештеги. Каждая фраза, слово и хештег — отдельный запрос. */
export type Topic = { id: string; name: string; phrases: string[]; ru: string; kz: string; en: string; tags: string[]; enabled: boolean };

export type IdeasSettings = {
  enabled: boolean;
  everyDays: number;
  time: string;
  freshDays: number;
  minViews: number;
  maxDurationSec: number;
  perTopic: number;
  maxPerDigest: number;
  /** Роликов на один запрос (слово или хештег) с каждой Площадки. */
  perWord: number;
  /** Сколько фраз, слов и хештегов всего можно завести во включённых Темах (на цену выпуска не влияет). */
  maxQueries: number;
  /** Собирать ли с Площадки; выключено — её места в выпуске занимают остальные. */
  tiktok: boolean;
  instagram: boolean;
  /** YouTube Shorts — официальный поиск, бесплатно (решение пользователя 25.12.2026, раньше был запасным). */
  youtube: boolean;
  /** Сборщик (актор Apify) — из списка SCRAPERS: у каждого свой формат запроса и ответа. */
  actorTiktok: string;
  actorInstagram: string;
  /** Запросов на выпуск; если Тем и слов больше, следующий выпуск берёт следующие по кругу. */
  queriesTiktok: number;
  queriesInstagram: number;
  /** Поисков YouTube на выпуск: бесплатная квота — 100 в сутки на весь сервис. */
  queriesYoutube: number;
  /** Роликов за один запуск сборщика (лимит бесплатного плана Apify: 100 и 50). */
  runItemsTiktok: number;
  runItemsInstagram: number;
  /** Предел суммы одного запуска, $ (maxTotalChargeUsd). */
  runCapTiktokUsd: number;
  runCapInstagramUsd: number;
  /** Искать ли в Instagram по хештегам (⚠️ у бесплатного сборщика не проверено, тикет 39). */
  instagramTags: boolean;
  /** Только ролики по теме: общие хештеги (#pov, #алматы) — со словами про авто в подписи, потом смысл каждого ролика проверяет ИИ. */
  autoOnly: boolean;
  topics: Topic[];
};

export type ModelTask = "transcribe" | "texts" | "report" | "ideas" | "scenarios" | "notes";
export const MODEL_TASK_IDS: ModelTask[] = ["transcribe", "texts", "report", "ideas", "scenarios", "notes"];
/** Модель по задаче + Потолок расходов Claude в месяц, $ (тикет 46). */
export type ModelSettings = Record<ModelTask, string> & { claudeCapUsd: number };

export type StorageSettings = {
  /** Через сколько дней удалять файлы Видео после «Завершено», «Отклонено», «Отозвано». */
  deleteAfterDays: number;
  /** Мало места: Уведомление Админам (мониторинг, тикет 24), ГБ. */
  lowDiskGb: number;
  /** Кому из Админов бот присылает Резервные копии (тикет 15); null — первому Админу. */
  backupRecipientId: number | null;
  /** Наибольший файл Видео, МБ (тикет 20): как у отправки в Telegram-канал через локальный Bot API. */
  maxUploadMb: number;
};

export type Settings = {
  platforms: Record<Platform, PlatformSettings>;
  report: ReportSettings;
  ideas: IdeasSettings;
  models: ModelSettings;
  storage: StorageSettings;
};
export type SectionId = keyof Settings;
export const SECTION_IDS: SectionId[] = ["platforms", "report", "ideas", "models", "storage"];

// ---------- справочники

export const PLATFORM_NAMES: Record<Platform, string> = {
  youtube: "YouTube",
  instagram: "Instagram",
  tiktok: "TikTok",
  telegram: "Telegram-канал",
  facebook: "Facebook",
  threads: "Threads",
};
export const PLATFORM_ABBR: Record<Platform, string> = {
  youtube: "YT", instagram: "IG", tiktok: "TT", telegram: "TG", facebook: "FB", threads: "TH",
};

/** Способы публикации на Площадку (тикет 10): TikTok — только через Buffer, остальные — напрямую. */
export const METHODS: Record<Platform, PublishMethod[]> = {
  youtube: ["direct"], instagram: ["direct"], tiktok: ["buffer"], telegram: ["direct"], facebook: ["direct"], threads: ["direct"],
};
export const METHOD_LABEL: Record<Platform, Record<PublishMethod, string>> = {
  youtube: { direct: "Напрямую (YouTube Data API)", buffer: "Через посредника" },
  instagram: { direct: "Напрямую (API Meta)", buffer: "Через посредника" },
  tiktok: { direct: "Напрямую (API TikTok)", buffer: "Через Buffer" },
  telegram: { direct: "Напрямую (бот в канале)", buffer: "Через посредника" },
  facebook: { direct: "Напрямую (API Meta)", buffer: "Через посредника" },
  threads: { direct: "Напрямую (API Meta)", buffer: "Через посредника" },
};

export const LANG_LABEL: Record<Lang, string> = { ru: "Русский", kz: "Казахский", both: "Оба" };
export const WEEKDAYS = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
export const VIRAL_FACTORS = [1.5, 2, 3];
export const IDEAS_EVERY = [2, 3, 7];
export const IDEAS_FRESH = [3, 7, 14];
export const DELETE_AFTER = [14, 30, 90];

/** Модели по задачам (тикет 06). Первая — рекомендуемая (★). */
// Claude по умолчанию везде, кроме расшифровки (решение пользователя 23.12.2026, тикет 45); OpenAI — запасные.
// Модели и цены сверены с platform.claude.com 23.12.2026: Fable 5.2 — новейшая, размышление адаптивное и всегда включено.
const CLAUDE = ["claude-fable-5-2", "claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"];
const first = (m: string, rest: string[]) => [m, ...rest.filter((x) => x !== m)];
export const MODEL_CHOICES: Record<ModelTask, string[]> = {
  transcribe: ["gpt-transcribe", "gpt-4o-transcribe"],
  texts: [...first("claude-opus-5-6", CLAUDE), "gpt-6-luna", "gpt-6.2-sol"],
  report: [...first("claude-opus-5-6", CLAUDE), "gpt-6-luna", "gpt-6.2-sol"],
  ideas: [...CLAUDE, "gpt-6.2-sol", "gpt-6-luna"],
  scenarios: [...CLAUDE, "gpt-6.2-sol", "gpt-6-luna"],
  notes: [...first("claude-sonnet-5-6", CLAUDE), "gpt-6-luna", "gpt-6.2-sol"],
};
/** Потолок расходов Claude, $ в месяц. */
export const CLAUDE_CAP = { min: 1, max: 1000, default: 30 };
/** Подпись модели в списке: кто и сколько стоит (вход / выход за 1M токенов, расшифровка — за минуту). */
export const MODEL_NOTE: Record<string, string> = {
  "gpt-transcribe": "OpenAI · $0.0045/мин",
  "gpt-4o-transcribe": "OpenAI · устаревшая, до 26.02.2027",
  "gpt-6-luna": "OpenAI · $0.10 / $0.50",
  "gpt-6.2-sol": "OpenAI · $2 / $10",
  "claude-fable-5-2": "Claude · $8 / $40",
  "claude-opus-5-6": "Claude · $4 / $20",
  "claude-sonnet-5-6": "Claude · $2 / $10",
  "claude-haiku-5-5": "Claude · $0.10 / $0.50",
};

export const MODEL_TASKS: Record<ModelTask, [string, string]> = {
  transcribe: ["Расшифровка", "речь Видео и голос Заметок → текст, всегда OpenAI"],
  texts: ["Тексты публикации", "заголовки, описания, хештеги"],
  report: ["Отчёт аналитики", "разбор «почему залетело»"],
  ideas: ["Подборка идей", "разбор «почему выстрелил»"],
  scenarios: ["Сценарии", "к Заметкам, Нашим хитам и Подборке — с размышлением"],
  notes: ["Разбор Заметки", "дата события и суть"],
};

/** Сборщики роликов, формат которых сервис знает (тикеты 39, 40): имя актора Apify → подпись в Настройках. */
export const SCRAPERS: Record<"tiktok" | "instagram", Record<string, string>> = {
  tiktok: {
    "xmolodtsov/tiktok-search-scraper": "xmolodtsov · бесплатный план",
    "apidojo/tiktok-scraper": "apidojo · нужен тариф Apify Starter ($19 в месяц)",
  },
  instagram: {
    "seemuapps/instagram-keyword-posts-scraper": "seemuapps · бесплатный план",
    "apidojo/instagram-scraper": "apidojo · нужен тариф Apify Starter ($19 в месяц)",
  },
};

/** Ограничения ввода. */
export const LIMITS = {
  slots: 12,
  instruction: 2000,
  hashtags: 30,
  hashtag: 60,
  signature: 300,
  topics: 30,
  topicTags: 15,
  topicPhrases: 10,
  topicName: 60,
  word: 60,
};

// ---------- значения по умолчанию

// Тексты всегда короткие, на всех Площадках (решение пользователя 21.12.2026, тикет 25).
// Без длинного тире: модель копирует стиль инструкций (тикет 50).
const INSTRUCTIONS: Record<Platform, string> = {
  youtube: "Коротко. Заголовок до 60 символов: суть, без кликбейта. Описание: 1 или 2 предложения, 2 или 3 хештега.",
  instagram: "Коротко: 1 или 2 предложения, первое цепляет цифрой или вопросом. Можно 1 эмодзи. 2 или 3 хештега.",
  tiktok: "Коротко: одна фраза разговорным языком, крючок в начале. 2 или 3 хештега.",
  telegram: "Коротко: 1 или 2 предложения по делу, что на видео и чем полезно. Без хештегов в середине текста.",
  facebook: "Коротко: 1 или 2 предложения, что показано и какая польза для автосервиса. 2 или 3 хештега.",
  threads: "Коротко: одна живая фраза, как реплика в разговоре. Можно вопрос к аудитории.",
};

/** Направления пользователя (25.12.2026, тикет 40): хештеги и фразы — дословно его список. */
const DIRECTIONS: [name: string, phrases: string[], tags: string][] = [
  ["Юмор про автосервисы и механиков", ["mechanic POV", "mechanic comedy skit"],
    "#автоюмор #юморсто #буднисто #автомеханик #приколысто #mechanichumor #mechanicmemes #mechaniclife #mechanicproblems #shoplife #carmemes"],
  ["Автодиагностика и автосканеры", [],
    "#автодиагностика #автосканер #автоэлектрик #диагностикаавто #cardiagnostics #automotivediagnostics #diagnostictools #scantool #autoelectrician"],
  ["Оборудование для СТО", [],
    "#оборудованиедлясто #автооборудование #гаражноеоборудование #autotools #workshoptools #garageequipment #automotivetools #toolreview #toolasmr"],
  ["Ситуации с клиентами", ["mechanic vs customer"],
    "#автосервис #клиенты #буднимеханика #customerstories #customerproblems #customerhumor #repairshop"],
  ["Креативные форматы и скетчи", ["old school vs modern mechanic", "types of mechanics", "if tools could talk"],
    "#скетч #пародия #офисныйюмор #pov #comedysketch #expectationvsreality #workplacehumor #typesofpeople #producthumor"],
  ["Обзоры и сравнения оборудования", [],
    "#launchx431 #thinkcar #jaltest #autel #texa #sivik #magicmotorsport #korhex #elm327 #toolcomparison #tooltesting #unboxingtools"],
  ["Ремонт и технические лайфхаки", [],
    "#ремонтавто #чиптюнинг #автоэлектрика #autorepair #carrepair #mechanictips #automotivetips #ecutuning #truckdiagnostics"],
  ["Казахстанский юмор про сервисы", [],
    "#автокз #стоказахстан #автосервисалматы #казахскийюмор #алматы #казахстан"],
];

/** Прежние стартовые Темы: слова предложил ИИ, казахские не проверены. Не удалены, а выключены (решение пользователя 25.12.2026). */
const STARTER: Record<string, Pick<Topic, "kz" | "en" | "tags">> = {
  t1: { kz: "көлікке чип тюнинг", en: "chip tuning", tags: ["#чиптюнинг", "#chiptuning", "#stage1"] },
  t2: { kz: "көлік диагностикасы", en: "car diagnostics", tags: ["#автодиагностика", "#диагностикаавто", "#cardiagnostics"] },
  t3: { kz: "автосервис жабдықтары", en: "auto repair shop equipment", tags: ["#автосервис", "#оборудованиедляавтосервиса", "#garageequipment"] },
  t4: { kz: "ЭБУ жөндеу", en: "ECU repair", tags: ["#ремонтэбу", "#прошивкаэбу", "#ecurepair"] },
  t5: { kz: "автосервис бизнесі", en: "auto repair business", tags: ["#автобизнес", "#сто", "#autorepairshop"] },
};

export function defaultSettings(): Settings {
  const platforms = {} as Record<Platform, PlatformSettings>;
  for (const p of PLATFORMS) {
    platforms[p] = {
      enabled: true,
      slots: [],
      language: "ru",
      instruction: INSTRUCTIONS[p],
      hashtags: [],
      signature: "",
      method: METHODS[p][0]!,
    };
  }
  const topic = (id: string, name: string): Topic => ({ id, name, phrases: [], ru: name, ...STARTER[id]!, enabled: false });
  return {
    platforms,
    report: {
      daily: { enabled: true, time: "09:00" },
      weekly: { enabled: true, time: "09:30", weekday: 1 },
      monthly: { enabled: true, time: "10:00" },
      collect: true,
      tiktokFollowers: true,
      viralFactor: 2,
    },
    ideas: {
      enabled: true,
      everyDays: 3,
      time: "10:00",
      freshDays: 7,
      minViews: 10_000,
      maxDurationSec: 180,
      perTopic: 3,
      maxPerDigest: 10,
      // Бесплатный план Apify (тикет 39): 10 выпусков в месяц укладываются в $5.
      perWord: 10,
      maxQueries: 100,
      tiktok: true,
      instagram: true,
      youtube: true,
      actorTiktok: "xmolodtsov/tiktok-search-scraper",
      actorInstagram: "seemuapps/instagram-keyword-posts-scraper",
      queriesTiktok: 20,
      queriesInstagram: 5,
      queriesYoutube: 15,
      runItemsTiktok: 100,
      runItemsInstagram: 50,
      runCapTiktokUsd: 0.04,
      runCapInstagramUsd: 0.2,
      instagramTags: true,
      autoOnly: true,
      topics: [
        ...DIRECTIONS.map(([name, phrases, tags], i): Topic => ({ id: `d${i + 1}`, name, phrases, ru: "", kz: "", en: "", tags: tags.split(" "), enabled: true })),
        topic("t1", "чип-тюнинг"),
        topic("t2", "диагностика авто"),
        topic("t3", "оборудование для автосервиса"),
        topic("t4", "ремонт ЭБУ"),
        topic("t5", "автосервис как бизнес"),
      ],
    },
    models: {
      transcribe: "gpt-transcribe",
      texts: "claude-opus-5-6",
      report: "claude-opus-5-6",
      ideas: "claude-fable-5-2",
      scenarios: "claude-fable-5-2",
      notes: "claude-sonnet-5-6",
      claudeCapUsd: CLAUDE_CAP.default,
    },
    storage: { deleteAfterDays: 30, lowDiskGb: 5, backupRecipientId: null, maxUploadMb: 2000 },
  };
}

// ---------- проверка ввода

export class SettingsError extends Error {}

const fail = (msg: string): never => {
  throw new SettingsError(msg);
};
const obj = (v: unknown, what: string): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(`${what}: ожидался набор значений`);
const bool = (v: unknown, what: string): boolean => (typeof v === "boolean" ? v : fail(`${what}: ожидалось да/нет`));
const text = (v: unknown, what: string, max: number): string => {
  if (typeof v !== "string") return fail(`${what}: ожидался текст`);
  const s = v.trim();
  if (s.length > max) fail(`${what}: не длиннее ${max} символов`);
  return s;
};
const oneOf = <T>(v: unknown, list: readonly T[], what: string): T =>
  list.includes(v as T) ? (v as T) : fail(`${what}: недопустимое значение`);
const int = (v: unknown, what: string, min: number, max: number): number => {
  const n = typeof v === "string" ? Number(v.replace(/\s/g, "")) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) fail(`${what}: целое число от ${min} до ${max}`);
  return n as number;
};

const money = (v: unknown, what: string, min: number, max: number): number => {
  const n = typeof v === "string" ? Number(v.replace(/[\s$]/g, "").replace(",", ".")) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max) fail(`${what}: сумма от ${min} до ${max}`);
  return Math.round((n as number) * 1000) / 1000;
};

/** «9:5», «09:05», « 9.05 » → «09:05». */
export function normalizeTime(v: unknown, what = "Время"): string {
  const m = typeof v === "string" ? /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(v) : null;
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return fail(`${what}: время в виде ЧЧ:ММ, например 09:00`);
  return `${m[1]!.padStart(2, "0")}:${m[2]}`;
}

/** Фразы из строки или списка: разделители — запятая и новая строка, повторы убираются. */
function normalizePhrases(v: unknown, what: string): string[] {
  const raw: unknown[] = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;\n]+/) : fail(`${what}: ожидался текст`);
  const out: string[] = [];
  for (const x of raw) {
    const s = text(x, what, LIMITS.word);
    if (s && !out.some((p) => p.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  if (out.length > LIMITS.topicPhrases) fail(`${what}: не больше ${LIMITS.topicPhrases}`);
  return out;
}

/** Хештеги из строки или списка: разделители — пробелы и запятые, «#» добавляется сам, повторы убираются. */
export function normalizeHashtags(v: unknown, what = "Хештеги"): string[] {
  const raw = Array.isArray(v) ? v.join(" ") : typeof v === "string" ? v : fail(`${what}: ожидался текст`);
  const out: string[] = [];
  for (const part of (raw as string).split(/[\s,;]+/)) {
    const word = part.replace(/^#+/, "");
    if (!word) continue;
    if (!/^[\p{L}\p{N}_]+$/u.test(word)) fail(`${what}: «${part}» — в хештеге только буквы, цифры и «_»`);
    if (word.length > LIMITS.hashtag) fail(`${what}: «${part}» слишком длинный`);
    const tag = `#${word}`;
    if (!out.some((t) => t.toLowerCase() === tag.toLowerCase())) out.push(tag);
  }
  if (out.length > LIMITS.hashtags) fail(`${what}: не больше ${LIMITS.hashtags}`);
  return out;
}

export function normalizeSlots(v: unknown, what = "Слоты"): string[] {
  if (!Array.isArray(v)) return fail(`${what}: ожидался список`);
  const set = [...new Set(v.map((s) => normalizeTime(s, what)))].sort();
  if (set.length > LIMITS.slots) fail(`${what}: не больше ${LIMITS.slots} в день`);
  return set;
}

function normalizePlatform(p: Platform, v: unknown): PlatformSettings {
  const name = PLATFORM_NAMES[p];
  const o = obj(v, name);
  return {
    enabled: bool(o.enabled, `${name}, включена`),
    slots: normalizeSlots(o.slots, `${name}, Слоты`),
    language: oneOf(o.language, ["ru", "kz", "both"] as const, `${name}, язык`),
    instruction: text(o.instruction, `${name}, инструкция для ИИ`, LIMITS.instruction),
    hashtags: normalizeHashtags(o.hashtags, `${name}, хештеги`),
    signature: text(o.signature, `${name}, подпись`, LIMITS.signature),
    method: oneOf(o.method, METHODS[p], `${name}, способ публикации`),
  };
}

function normalizeReport(v: unknown): ReportSettings {
  const o = obj(v, "Отчёт аналитики");
  const d = obj(o.daily, "Дневной Отчёт");
  const w = obj(o.weekly, "Недельный Отчёт");
  const m = obj(o.monthly, "Месячный Отчёт");
  return {
    daily: { enabled: bool(d.enabled, "Дневной Отчёт"), time: normalizeTime(d.time, "Дневной Отчёт") },
    weekly: {
      enabled: bool(w.enabled, "Недельный Отчёт"),
      time: normalizeTime(w.time, "Недельный Отчёт"),
      weekday: int(w.weekday, "Недельный Отчёт, день недели", 1, 7),
    },
    monthly: { enabled: bool(m.enabled, "Месячный Отчёт"), time: normalizeTime(m.time, "Месячный Отчёт") },
    // Панель, открытая до обновления, этих полей не присылает — остаётся значение по умолчанию.
    collect: o.collect === undefined ? true : bool(o.collect, "Сбор цифр"),
    tiktokFollowers: o.tiktokFollowers === undefined ? true : bool(o.tiktokFollowers, "Подписчики TikTok"),
    viralFactor: oneOf(o.viralFactor, VIRAL_FACTORS, "Порог «Залетело»"),
  };
}

function normalizeTopics(v: unknown, maxQueries: number): Topic[] {
  if (!Array.isArray(v)) return fail("Темы: ожидался список");
  if (v.length > LIMITS.topics) fail(`Темы: не больше ${LIMITS.topics}`);
  const ids = new Set<string>();
  const topics = v.map((t, i) => {
    const o = obj(t, `Тема ${i + 1}`);
    const name = text(o.name, `Тема ${i + 1}`, LIMITS.topicName);
    if (!name) fail(`Тема ${i + 1}: нужно название`);
    let id = typeof o.id === "string" && /^[\w-]{1,40}$/.test(o.id) ? o.id : "";
    if (!id || ids.has(id)) id = `t${Date.now().toString(36)}${i}`;
    ids.add(id);
    const topic: Topic = {
      id,
      name,
      phrases: normalizePhrases(o.phrases ?? [], `Тема «${name}», фразы`),
      ru: text(o.ru ?? "", `${name}, слово RU`, LIMITS.word),
      kz: text(o.kz ?? "", `${name}, слово KZ`, LIMITS.word),
      en: text(o.en ?? "", `${name}, слово EN`, LIMITS.word),
      tags: normalizeHashtags(o.tags ?? [], `Тема «${name}», хештеги`),
      enabled: bool(o.enabled, `${name}, включена`),
    };
    if (topic.tags.length > LIMITS.topicTags) fail(`Тема «${name}»: не больше ${LIMITS.topicTags} хештегов`);
    if (topic.enabled && !topic.ru && !topic.kz && !topic.en && !topic.phrases.length && !topic.tags.length) fail(`Тема «${name}»: нужна хотя бы одна фраза, слово поиска или хештег`);
    return topic;
  });
  const names = topics.map((t) => t.name.toLowerCase());
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) fail(`Тема «${dup}» повторяется`);
  if (searchQueries(topics) > maxQueries) fail(`Темы: не больше ${maxQueries} фраз, слов и хештегов во включённых Темах`);
  return topics;
}

/** Сколько всего запросов во включённых Темах: фразы, слова RU/KZ/EN и хештеги. */
export function searchQueries(topics: Topic[]): number {
  // В черновике панели фразы и хештеги — ещё строка. У Темы, сохранённой раньше, фраз нет.
  const size = (v: string[] | string | undefined, by: RegExp) => (typeof v === "string" ? v.split(by) : v ?? []).filter((x) => x.trim()).length;
  return topics.filter((t) => t.enabled).reduce((n, t) => n + [t.ru, t.kz, t.en].filter(Boolean).length + size(t.phrases, /[,;\n]+/) + size(t.tags, /[\s,;]+/), 0);
}

function normalizeIdeas(v: unknown): IdeasSettings {
  // Чего нет (панель открыта до обновления) — значение по умолчанию.
  const o: Record<string, unknown> = { ...defaultSettings().ideas, ...upgradeIdeas(obj(v, "Подборка идей")) };
  const maxQueries = int(o.maxQueries, "Подборка, фраз, слов и хештегов всего", 1, 200);
  return {
    enabled: bool(o.enabled, "Подборка идей"),
    everyDays: oneOf(o.everyDays, IDEAS_EVERY, "Подборка, как часто"),
    time: normalizeTime(o.time, "Подборка, время"),
    freshDays: oneOf(o.freshDays, IDEAS_FRESH, "Подборка, свежесть роликов"),
    minViews: int(o.minViews, "Подборка, минимум просмотров", 100, 100_000_000),
    maxDurationSec: int(o.maxDurationSec, "Подборка, максимальная длина", 15, 3600),
    perTopic: int(o.perTopic, "Подборка, роликов на Тему", 1, 10),
    maxPerDigest: int(o.maxPerDigest, "Подборка, роликов в выпуске", 1, 30),
    perWord: int(o.perWord, "Подборка, роликов на запрос", 5, 50),
    maxQueries,
    tiktok: bool(o.tiktok, "Подборка, собирать TikTok"),
    instagram: bool(o.instagram, "Подборка, собирать Instagram"),
    youtube: bool(o.youtube, "Подборка, собирать YouTube"),
    actorTiktok: oneOf(o.actorTiktok, Object.keys(SCRAPERS.tiktok), "Сборщик TikTok"),
    actorInstagram: oneOf(o.actorInstagram, Object.keys(SCRAPERS.instagram), "Сборщик Instagram"),
    queriesTiktok: int(o.queriesTiktok, "Подборка, запросов в TikTok", 1, 90),
    queriesInstagram: int(o.queriesInstagram, "Подборка, запросов в Instagram", 1, 90),
    queriesYoutube: int(o.queriesYoutube, "Подборка, поисков в YouTube", 1, 30),
    runItemsTiktok: int(o.runItemsTiktok, "Подборка, роликов за запуск TikTok", 5, 1000),
    runItemsInstagram: int(o.runItemsInstagram, "Подборка, роликов за запуск Instagram", 5, 1000),
    runCapTiktokUsd: money(o.runCapTiktokUsd, "Предел суммы запуска TikTok, $", 0.005, 5),
    runCapInstagramUsd: money(o.runCapInstagramUsd, "Предел суммы запуска Instagram, $", 0.005, 5),
    instagramTags: bool(o.instagramTags, "Подборка, хештеги в Instagram"),
    autoOnly: bool(o.autoOnly, "Подборка, общие хештеги"),
    topics: normalizeTopics(o.topics, maxQueries),
  };
}

/**
 * Раздел, сохранённый до тикета 40 (нет maxQueries): сборщики apidojo и 20 роликов на слово на бесплатном плане
 * не работают (тикет 39) — берём новые умолчания. К сохранённым Темам добавляем 8 направлений, прежние стартовые
 * выключаем, но не удаляем (решение пользователя 25.12.2026). Свои Темы Админа и всё остальное не трогаем.
 */
function upgradeIdeas(o: Record<string, unknown>): Record<string, unknown> {
  if (o.maxQueries !== undefined) return o;
  const { perWord, actorTiktok, actorInstagram, youtubeFallback, ...rest } = o;
  if (!Array.isArray(o.topics) || o.topics.some((t) => !t || typeof t !== "object")) return rest;
  const def = defaultSettings().ideas;
  const saved = (o.topics as Topic[]).map((t): Topic => {
    const next = { ...t, phrases: t.phrases ?? [], tags: t.tags ?? [] };
    // Переименованная Тема — уже не стартовая.
    const s = def.topics.find((d) => d.id === t.id && d.name === t.name);
    if (!s) return next;
    return { ...next, kz: t.kz || s.kz, en: t.en || s.en, tags: t.tags ?? s.tags, enabled: s.enabled };
  });
  const names = new Set(saved.map((t) => String(t.name).toLowerCase()));
  const topics = [...def.topics.filter((t) => t.enabled && !names.has(t.name.toLowerCase())), ...saved];
  // Своих Тем много — общий предел не должен помешать их сохранить.
  return { ...rest, topics, maxQueries: Math.max(def.maxQueries, searchQueries(topics)) };
}

function normalizeModels(v: unknown): ModelSettings {
  const o = obj(v, "Модели ИИ");
  const def = defaultSettings().models;
  const out = {} as ModelSettings;
  for (const k of MODEL_TASK_IDS) out[k] = o[k] === undefined ? def[k] : oneOf(o[k], MODEL_CHOICES[k], MODEL_TASKS[k][0]);
  out.claudeCapUsd =
    o.claudeCapUsd === undefined ? def.claudeCapUsd : int(o.claudeCapUsd, "Потолок расходов Claude, $ в месяц", CLAUDE_CAP.min, CLAUDE_CAP.max);
  return out;
}

function normalizeStorage(v: unknown, adminIds: number[]): StorageSettings {
  const o = obj(v, "Хранение и копии");
  const rid = o.backupRecipientId;
  if (rid !== null && rid !== undefined && !adminIds.includes(rid as number)) fail("Копии можно присылать только Админу");
  return {
    deleteAfterDays: oneOf(o.deleteAfterDays, DELETE_AFTER, "Удалять файлы Видео"),
    lowDiskGb: int(o.lowDiskGb, "Порог «мало места», ГБ", 1, 100),
    maxUploadMb: o.maxUploadMb === undefined ? 2000 : int(o.maxUploadMb, "Наибольший файл Видео, МБ", 50, 2000),
    backupRecipientId: (rid ?? null) as number | null,
  };
}

/** Проверить и привести раздел к правильному виду. Ошибка — SettingsError с понятным текстом. */
export function normalizeSection<K extends SectionId>(id: K, value: unknown, opts: { adminIds?: number[] } = {}): Settings[K] {
  switch (id) {
    case "platforms": {
      const o = obj(value, "Площадки");
      const out = {} as Record<Platform, PlatformSettings>;
      for (const p of PLATFORMS) out[p] = normalizePlatform(p, o[p]);
      return out as Settings[K];
    }
    case "report":
      return normalizeReport(value) as Settings[K];
    case "ideas":
      return normalizeIdeas(value) as Settings[K];
    case "models":
      return normalizeModels(value) as Settings[K];
    case "storage":
      return normalizeStorage(value, opts.adminIds ?? []) as Settings[K];
  }
  return fail(`Неизвестный раздел настроек «${String(id)}»`);
}

/** Сохранённое значение поверх значений по умолчанию: новые поля из следующих Частей получают значение сами. */
export function mergeDefaults<K extends SectionId>(id: K, stored: unknown): Settings[K] {
  const def = defaultSettings()[id];
  if (!stored || typeof stored !== "object") return def;
  if (id === "platforms") {
    const out = {} as Record<Platform, PlatformSettings>;
    for (const p of PLATFORMS) out[p] = { ...(def as Settings["platforms"])[p], ...((stored as any)[p] ?? {}) };
    return out as Settings[K];
  }
  const merged: any = { ...def, ...(id === "ideas" ? upgradeIdeas(stored as Record<string, unknown>) : (stored as object)) };
  if (id === "report") for (const k of ["daily", "weekly", "monthly"]) merged[k] = { ...(def as any)[k], ...(merged[k] ?? {}) };
  return merged;
}

// ---------- отличия: для Журнала действий и полосы несохранённых изменений

const yes = (b: boolean) => (b ? "вкл" : "выкл");
const quote = (s: string, max = 40) => (s ? `«${s.length > max ? s.slice(0, max - 1) + "…" : s}»` : "пусто");
const list = (a: string[]) => (a.length ? a.join(" ") : "нет");

export type Change = { section: SectionId; label: string; from: string; to: string };

export function changeText(c: Change): string {
  return `${c.label}: ${c.from} → ${c.to}`;
}

/** Что поменялось в разделе, человеческими словами. */
export function diffSection<K extends SectionId>(id: K, a: Settings[K], b: Settings[K], names: { people?: Record<number, string> } = {}): Change[] {
  const out: Change[] = [];
  const add = (label: string, from: string, to: string) => {
    if (from !== to) out.push({ section: id, label, from, to });
  };
  if (id === "platforms") {
    const x = a as Settings["platforms"];
    const y = b as Settings["platforms"];
    for (const p of PLATFORMS) {
      const n = PLATFORM_NAMES[p];
      add(`${n} — включена`, yes(x[p].enabled), yes(y[p].enabled));
      add(`${n} — Слоты`, list(x[p].slots), list(y[p].slots));
      add(`${n} — язык`, LANG_LABEL[x[p].language], LANG_LABEL[y[p].language]);
      add(`${n} — инструкция для ИИ`, quote(x[p].instruction), quote(y[p].instruction));
      add(`${n} — хештеги`, list(x[p].hashtags), list(y[p].hashtags));
      add(`${n} — подпись`, quote(x[p].signature), quote(y[p].signature));
      add(`${n} — способ публикации`, METHOD_LABEL[p][x[p].method], METHOD_LABEL[p][y[p].method]);
    }
  } else if (id === "report") {
    const x = a as ReportSettings;
    const y = b as ReportSettings;
    add("Дневной Отчёт", yes(x.daily.enabled), yes(y.daily.enabled));
    add("Дневной Отчёт — время", x.daily.time, y.daily.time);
    add("Недельный Отчёт", yes(x.weekly.enabled), yes(y.weekly.enabled));
    add("Недельный Отчёт — время", x.weekly.time, y.weekly.time);
    add("Недельный Отчёт — день", WEEKDAYS[x.weekly.weekday - 1]!, WEEKDAYS[y.weekly.weekday - 1]!);
    add("Месячный Отчёт", yes(x.monthly.enabled), yes(y.monthly.enabled));
    add("Месячный Отчёт — время", x.monthly.time, y.monthly.time);
    add("Сбор цифр каждую ночь", yes(x.collect), yes(y.collect));
    add("Подписчики TikTok через Apify", yes(x.tiktokFollowers), yes(y.tiktokFollowers));
    add("Порог «Залетело»", `×${x.viralFactor}`, `×${y.viralFactor}`);
  } else if (id === "ideas") {
    const x = a as IdeasSettings;
    const y = b as IdeasSettings;
    add("Подборка идей", yes(x.enabled), yes(y.enabled));
    add("Подборка — как часто", `раз в ${x.everyDays} дн.`, `раз в ${y.everyDays} дн.`);
    add("Подборка — время", x.time, y.time);
    add("Подборка — свежесть роликов", `${x.freshDays} дн.`, `${y.freshDays} дн.`);
    add("Подборка — минимум просмотров", String(x.minViews), String(y.minViews));
    add("Подборка — максимальная длина", `${x.maxDurationSec} с`, `${y.maxDurationSec} с`);
    add("Подборка — роликов на Тему", String(x.perTopic), String(y.perTopic));
    add("Подборка — роликов в выпуске", String(x.maxPerDigest), String(y.maxPerDigest));
    add("Подборка — роликов на запрос", String(x.perWord), String(y.perWord));
    add("Подборка — фраз, слов и хештегов всего", String(x.maxQueries), String(y.maxQueries));
    add("Подборка — собирать TikTok", yes(x.tiktok), yes(y.tiktok));
    add("Подборка — собирать Instagram", yes(x.instagram), yes(y.instagram));
    add("Подборка — собирать YouTube", yes(x.youtube), yes(y.youtube));
    add("Сборщик TikTok", x.actorTiktok, y.actorTiktok);
    add("Сборщик Instagram", x.actorInstagram, y.actorInstagram);
    add("TikTok — запросов на выпуск", String(x.queriesTiktok), String(y.queriesTiktok));
    add("Instagram — запросов на выпуск", String(x.queriesInstagram), String(y.queriesInstagram));
    add("YouTube — поисков на выпуск", String(x.queriesYoutube), String(y.queriesYoutube));
    add("TikTok — роликов за запуск", String(x.runItemsTiktok), String(y.runItemsTiktok));
    add("Instagram — роликов за запуск", String(x.runItemsInstagram), String(y.runItemsInstagram));
    add("TikTok — предел суммы запуска", `$${x.runCapTiktokUsd}`, `$${y.runCapTiktokUsd}`);
    add("Instagram — предел суммы запуска", `$${x.runCapInstagramUsd}`, `$${y.runCapInstagramUsd}`);
    add("Instagram — поиск по хештегам", yes(x.instagramTags), yes(y.instagramTags));
    add("Только ролики про автосервис", yes(x.autoOnly), yes(y.autoOnly));
    const before = new Map(x.topics.map((t) => [t.id, t]));
    const after = new Map(y.topics.map((t) => [t.id, t]));
    for (const t of y.topics) {
      const o = before.get(t.id);
      const words = (q: Topic) => [q.ru, q.kz, q.en].map((w) => w || "—").join(" / ");
      if (!o) out.push({ section: id, label: `Тема «${t.name}»`, from: "нет", to: `добавлена (${words(t)})` });
      else {
        add(`Тема «${o.name}» — название`, o.name, t.name);
        add(`Тема «${t.name}»`, o.enabled ? "включена" : "выключена", t.enabled ? "включена" : "выключена");
        add(`Тема «${t.name}» — слова RU / KZ / EN`, words(o), words(t));
        add(`Тема «${t.name}» — фразы`, list(o.phrases), list(t.phrases));
        add(`Тема «${t.name}» — хештеги`, list(o.tags), list(t.tags));
      }
    }
    for (const o of x.topics) if (!after.has(o.id)) out.push({ section: id, label: `Тема «${o.name}»`, from: "была", to: "удалена" });
  } else if (id === "models") {
    const x = a as ModelSettings;
    const y = b as ModelSettings;
    for (const k of MODEL_TASK_IDS) add(`Модель: ${MODEL_TASKS[k][0]}`, x[k], y[k]);
    add("Потолок расходов Claude", `$${x.claudeCapUsd}`, `$${y.claudeCapUsd}`);
  } else if (id === "storage") {
    const x = a as StorageSettings;
    const y = b as StorageSettings;
    const who = (rid: number | null) => (rid === null ? "первому Админу" : names.people?.[rid] ?? `#${rid}`);
    add("Удалять файлы Видео через", `${x.deleteAfterDays} дн.`, `${y.deleteAfterDays} дн.`);
    add("Порог «мало места»", `${x.lowDiskGb} ГБ`, `${y.lowDiskGb} ГБ`);
    add("Наибольший файл Видео", `${x.maxUploadMb} МБ`, `${y.maxUploadMb} МБ`);
    add("Куда присылать копии", who(x.backupRecipientId), who(y.backupRecipientId));
  }
  return out;
}

export function diffAll(a: Settings, b: Settings, names: { people?: Record<number, string> } = {}): Change[] {
  return SECTION_IDS.flatMap((id) => diffSection(id, a[id], b[id], names));
}
