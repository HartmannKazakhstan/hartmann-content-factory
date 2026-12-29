// Подборка идей (тикеты 19, 40, 45): какие запросы идут в выпуск, какой ролик «выстрелил», отбор, оценка цены.
// Чистые функции — общие для работника и панели.
import type { IdeasSettings, Topic } from "./settings.ts";

export type SourceId = "tiktok" | "instagram" | "youtube";
export const SOURCE_NAMES: Record<SourceId, string> = { tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube" };

/** Один запрос к сборщику: слово или хештег (с «#») одной Темы. */
export type Query = { text: string; tag: boolean; topicId: string };

/** Ролик в едином виде, какой бы сборщик его ни нашёл. null — сборщик не сказал. */
export type FoundVideo = {
  source: SourceId;
  externalId: string;
  url: string;
  caption: string;
  hashtags: string[];
  author: string;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  durationSec: number | null;
  publishedAt: string | null;
  /** Временная ссылка на обложку. */
  coverUrl: string | null;
  /** Готовые субтитры TikTok (временные ссылки, WebVTT). */
  subtitles: { lang: string; url: string }[];
  /** Временная ссылка на видео Instagram: из него берём только звук. */
  mediaUrl: string | null;
  query: Query;
};

export type PickedVideo = FoundVideo & { viewsPerDay: number };

export const videoKey = (v: Pick<FoundVideo, "source" | "externalId">) => `${v.source}:${v.externalId}`;

const DAY = 86_400_000;
const same = (s: string) => s.trim().toLowerCase();
const phrasesOf = (t: Topic): Query[] => (t.phrases ?? []).map((text) => ({ text, tag: false, topicId: t.id }));
const wordsOf = (t: Topic): Query[] => [t.ru, t.kz, t.en].filter(Boolean).map((text) => ({ text, tag: false, topicId: t.id }));
const tagsOf = (t: Topic): Query[] => t.tags.map((text) => ({ text, tag: true, topicId: t.id }));

/**
 * Запросы Площадки на выпуск — поровну от каждой Темы: сначала фразы, потом слова и хештеги вперемежку (RU, #1, KZ, #2, EN, #3).
 * Всё не влезает в limit — следующий выпуск (turn) продолжает с того места, где остановился прошлый: у каждой Темы свой круг.
 * Пока limit не меньше числа Тем, каждая Тема есть в каждом выпуске.
 */
export function pickQueries(topics: Topic[], limit: number, turn: number, withTags = true): Query[] {
  const seen = new Set<string>();
  const rings = topics
    .filter((t) => t.enabled)
    .map((t) => {
      const words = wordsOf(t);
      const tags = withTags ? tagsOf(t) : [];
      const ring = phrasesOf(t);
      for (let i = 0; i < Math.max(words.length, tags.length); i++) ring.push(...[words[i], tags[i]].filter((q) => q !== undefined));
      // Одно слово в двух Темах ищем один раз.
      return ring.filter((q) => !seen.has(same(q.text)) && seen.add(same(q.text)));
    })
    .filter((r) => r.length);
  if (!rings.length || limit < 1) return [];
  const total = rings.reduce((n, r) => n + r.length, 0);
  const size = Math.min(limit, total);
  // Проигрываем раздачу с первого выпуска: какие запросы достались прошлым, нигде хранить не нужно.
  const asked = rings.map(() => 0);
  let out: Query[] = [];
  for (let t = total > limit ? 0 : turn, at = 0; t <= turn; t++) {
    out = [];
    const now = rings.map(() => 0);
    for (; out.length < size; at = (at + 1) % rings.length) {
      const ring = rings[at]!;
      if (now[at]! >= ring.length) continue; // Тема уже спрошена целиком
      out.push(ring[asked[at]! % ring.length]!);
      asked[at]!++;
      now[at]!++;
    }
  }
  return out;
}

// ---------- общие хештеги

/** Хештеги, под которыми больше чужого, чем про автосервис. */
export const BROAD_TAGS: ReadonlySet<string> = new Set(
  ("#клиенты #customerstories #customerproblems #customerhumor #скетч #пародия #офисныйюмор #pov #comedysketch #expectationvsreality " +
    "#workplacehumor #typesofpeople #producthumor #казахскийюмор #алматы #казахстан #shoplife #юмор #приколы #humor #funny #skit").split(" "),
);
/** Слова про авто и сервис на трёх языках. «автор», «автомат», «автограф», «carpet» сюда не попадают. */
const AUTO_WORDS = new RegExp(
  [
    "авто(?!р(?!ем)|мат|ном|порт|граф|биог)", "механик", "машин", "тачк", "двигател", "мотор", "гараж", "шиномонтаж", "диагностик", "сканер", "чип-?тюнинг", "запчаст",
    "көлі[кг]", "(?<!\\p{L})(?:эбу|obd2?|ecu|elm327|x431|autel|jaltest|thinkcar|texa|launch x431)(?!\\p{L})",
    "mechanic", "garage", "vehicle", "automotive", "workshop", "repair ?shop", "scan ?tool", "(?<!\\p{L})(?:cars?|trucks?|engines?|tools?|auto)(?!\\p{L})",
    "(?:car|truck|auto) ?(?:repair|diagnos|meme|humor|service|shop|tok)",
  ].join("|"),
  "iu",
);
/** «СТО» — только заглавными или хештегом: «сто раз» — не про сервис. */
const STO = /(?<!\p{L})СТО(?!\p{L})|#[сС][тТ][оО](?:алматы|астана|шымкент|казахстан|кз)?(?!\p{L})/u;

/** Ролик по общему хештегу — про авто, если это видно из подписи или других хештегов. По остальным запросам не проверяем. */
export function aboutAuto(v: Pick<FoundVideo, "query" | "caption" | "hashtags">): boolean {
  if (!v.query.tag || !BROAD_TAGS.has(same(v.query.text))) return true;
  const text = `${v.caption} ${v.hashtags.join(" ")}`;
  return AUTO_WORDS.test(text) || STO.test(text);
}

type Rules = Pick<IdeasSettings, "freshDays" | "minViews" | "maxDurationSec" | "perTopic" | "maxPerDigest" | "autoOnly">;

/** Просмотры в сутки: просмотры ÷ возраст. Ролику меньше суток возраст считаем за сутки — иначе первые часы завышают. */
export function viewsPerDay(views: number, publishedAt: string, now: Date): number {
  return Math.round(views / Math.max(1, (now.getTime() - Date.parse(publishedAt)) / DAY));
}

/** «Выстрелил»: видео (не фото), вышло не раньше freshDays, от minViews просмотров, не длиннее maxDurationSec; по общему хештегу — про авто. */
export function isHit(v: FoundVideo, s: Rules, now: Date): boolean {
  if (v.views === null || !v.publishedAt || !v.durationSec) return false;
  if (s.autoOnly && !aboutAuto(v)) return false;
  const age = now.getTime() - Date.parse(v.publishedAt);
  return age >= -3600_000 && age <= s.freshDays * DAY && v.views >= s.minViews && v.durationSec <= s.maxDurationSec;
}

/**
 * Отбор в выпуск: до perTopic на Тему, всего не больше maxPerDigest, без уже показанных.
 * Места делятся между Площадками поровну: каждое следующее получает та, у которой роликов пока меньше, — одна громкая
 * Площадка не вытесняет остальные; кончились ролики у одной — её места берут другие. Внутри Площадки сначала Темы,
 * которых в выпуске ещё нет, потом — по просмотрам в сутки, умноженным на вес ролика (weight, по умолчанию 1).
 */
export function selectVideos(found: FoundVideo[], s: Rules, shown: ReadonlySet<string>, now: Date, weight: (v: FoundVideo) => number = () => 1): PickedVideo[] {
  const taken = new Set(shown);
  const picked: PickedVideo[] = [];
  const faster = (a: PickedVideo, b: PickedVideo) => b.viewsPerDay - a.viewsPerDay;
  const hits = found.filter((v) => isHit(v, s, now)).map((v) => ({ ...v, viewsPerDay: viewsPerDay(v.views!, v.publishedAt!, now) }))
    .sort((a, b) => b.viewsPerDay * weight(b) - a.viewsPerDay * weight(a));
  const ofTopic = (v: FoundVideo) => picked.filter((p) => p.query.topicId === v.query.topicId).length;
  const ofSource = (v: FoundVideo) => picked.filter((p) => p.source === v.source).length;
  while (picked.length < s.maxPerDigest) {
    // Сортировка устойчивая: при равенстве остаётся порядок по просмотрам в сутки с весом.
    const next = hits
      .filter((v) => !taken.has(videoKey(v)) && ofTopic(v) < s.perTopic)
      .sort((a, b) => ofSource(a) - ofSource(b) || Number(ofTopic(a) > 0) - Number(ofTopic(b) > 0))[0];
    if (!next) break;
    taken.add(videoKey(next));
    picked.push(next);
  }
  return picked.sort(faster);
}

// ---------- как прошёл сбор

/** ok — собрано; partial — часть запусков не удалась; failed — не собрано; off — выключено в Настройках. */
export type SourceStatus = "ok" | "partial" | "failed" | "off";
export type SourceReport = { source: SourceId; status: SourceStatus; queries: number; received: number; hits: number; usd: number | null; error: string | null };

/** Площадку не собрали вовсе. */
export const missed = (r: SourceReport) => r.status === "failed" || r.status === "off";

/** Пометки выпуска: «⚠️ TikTok сегодня не собран». Его места в выпуске уже заняли остальные Площадки. */
export function digestNotes(list: SourceReport[]): string[] {
  const text = { partial: "собран не полностью", off: "выключен в Настройках", failed: "сегодня не собран" };
  return list.flatMap((r) => (r.status === "ok" ? [] : [`⚠️ ${SOURCE_NAMES[r.source]} ${text[r.status]}`]));
}

// ---------- оценка цены (тикет 39: цены за ролик и за страницу поиска на бесплатном плане)

const PRICE_PER_QUERY: Record<string, (perWord: number) => number> = {
  "xmolodtsov/tiktok-search-scraper": (n) => n * 0.0003,
  "apidojo/tiktok-scraper": (n) => n * 0.0003,
  // Первый настоящий сбор: 41 ролик ≈ 31 страница поиска по $0,0045 (проба 39 на одном слове показывала вдвое меньше).
  "seemuapps/instagram-keyword-posts-scraper": (n) => n * 0.0015 + Math.ceil(n * 0.75) * 0.0045,
  "apidojo/instagram-scraper": (n) => n * 0.0005,
};
/** У этих сборщиков один запуск = один запрос: предел роликов у них общий на запуск, а хештег не подписан. */
export const oneQueryPerRun = (actor: string) => actor.startsWith("apidojo/");

export function queriesPerRun(actor: string, runItems: number, perWord: number): number {
  return oneQueryPerRun(actor) ? 1 : Math.max(1, Math.floor(runItems / perWord));
}

/** Бесплатный сборщик Instagram: следующий запуск — не раньше чем через 30 минут, второй подряд приходит пустым. */
const ONE_RUN_PER_DIGEST = "seemuapps/instagram-keyword-posts-scraper";

/** Запросов Площадки на выпуск: сколько задано в Настройках, но не больше, чем сборщик успеет за разрешённые запуски. */
export function queriesFor(s: IdeasSettings, source: SourceId): number {
  if (source === "youtube") return s.queriesYoutube;
  if (source === "tiktok") return s.queriesTiktok;
  return s.actorInstagram === ONE_RUN_PER_DIGEST ? Math.min(s.queriesInstagram, queriesPerRun(s.actorInstagram, s.runItemsInstagram, s.perWord)) : s.queriesInstagram;
}

/** Сколько примерно спишет Apify за один выпуск и больше какой суммы не спишет точно. */
export function digestCost(s: IdeasSettings): { usd: number; maxUsd: number } {
  let usd = 0;
  let maxUsd = 0;
  const add = (actor: string, limit: number, runItems: number, cap: number, tags: boolean) => {
    const n = pickQueries(s.topics, limit, 0, tags).length;
    const max = Math.ceil(n / queriesPerRun(actor, runItems, s.perWord)) * cap;
    usd += Math.min(max, n * (PRICE_PER_QUERY[actor]?.(s.perWord) ?? 0));
    maxUsd += max;
  };
  if (s.tiktok) add(s.actorTiktok, queriesFor(s, "tiktok"), s.runItemsTiktok, s.runCapTiktokUsd, true);
  if (s.instagram) add(s.actorInstagram, queriesFor(s, "instagram"), s.runItemsInstagram, s.runCapInstagramUsd, s.instagramTags);
  return { usd, maxUsd };
}
