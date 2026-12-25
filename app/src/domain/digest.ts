// Подборка идей (тикеты 19, 40, 45): какие запросы идут в выпуск, какой ролик «выстрелил», отбор, оценка цены.
// Чистые функции — общие для работника и панели.
import type { IdeasSettings, Topic } from "./settings.ts";

export type SourceId = "tiktok" | "instagram" | "youtube";
export const SOURCE_NAMES: Record<SourceId, string> = { tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube, запасной" };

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
const wordsOf = (t: Topic): Query[] => [t.ru, t.kz, t.en].filter(Boolean).map((text) => ({ text, tag: false, topicId: t.id }));
const tagsOf = (t: Topic): Query[] => t.tags.map((text) => ({ text, tag: true, topicId: t.id }));

/**
 * Запросы Площадки на выпуск — поровну от каждой Темы, слова и хештеги вперемежку (RU, #1, KZ, #2, EN, #3).
 * Всё не влезает в limit — следующий выпуск (turn) продолжает по кругу, так что за несколько выпусков ищем по всему списку.
 */
export function pickQueries(topics: Topic[], limit: number, turn: number, withTags = true): Query[] {
  const seen = new Set<string>();
  let rings = topics
    .filter((t) => t.enabled)
    .map((t) => {
      const words = wordsOf(t);
      const tags = withTags ? tagsOf(t) : [];
      const ring: Query[] = [];
      for (let i = 0; i < Math.max(words.length, tags.length); i++) ring.push(...[words[i], tags[i]].filter((q) => q !== undefined));
      // Одно слово в двух Темах ищем один раз.
      return ring.filter((q) => !seen.has(same(q.text)) && seen.add(same(q.text)));
    })
    .filter((r) => r.length);
  if (!rings.length || limit < 1) return [];
  const total = rings.reduce((n, r) => n + r.length, 0);
  if (total > limit) {
    const step = Math.max(1, Math.floor(limit / rings.length));
    rings = rotate(rings.map((r) => rotate(r, turn * step)), turn * limit);
  }
  const out: Query[] = [];
  for (let i = 0; out.length < Math.min(limit, total); i++) {
    for (const r of rings) if (r[i] && out.length < limit) out.push(r[i]!);
  }
  return out;
}
const rotate = <X>(a: X[], n: number): X[] => [...a.slice(n % a.length), ...a.slice(0, n % a.length)];

/** Запасной YouTube: только слова (до 15 поисков, тикет 19); у Темы без слов — её хештеги. */
export function youtubeQueries(topics: Topic[], limit = 15): Query[] {
  return pickQueries(topics.map((t) => (wordsOf(t).length ? { ...t, tags: [] } : t)), limit, 0);
}

type Rules = Pick<IdeasSettings, "freshDays" | "minViews" | "maxDurationSec" | "perTopic" | "maxPerDigest">;

/** Просмотры в сутки: просмотры ÷ возраст. Ролику меньше суток возраст считаем за сутки — иначе первые часы завышают. */
export function viewsPerDay(views: number, publishedAt: string, now: Date): number {
  return Math.round(views / Math.max(1, (now.getTime() - Date.parse(publishedAt)) / DAY));
}

/** «Выстрелил»: видео (не фото), вышло не раньше freshDays, от minViews просмотров, не длиннее maxDurationSec. */
export function isHit(v: FoundVideo, s: Rules, now: Date): boolean {
  if (v.views === null || !v.publishedAt || !v.durationSec) return false;
  const age = now.getTime() - Date.parse(v.publishedAt);
  return age >= -3600_000 && age <= s.freshDays * DAY && v.views >= s.minViews && v.durationSec <= s.maxDurationSec;
}

/**
 * Отбор в выпуск: топ perTopic на Тему по просмотрам в сутки, всего не больше maxPerDigest, без уже показанных.
 * Сначала лучший ролик каждой Темы, потом остальные — чтобы одна громкая Тема не вытеснила другие.
 * Запасной YouTube только добирает места после TikTok и Instagram.
 */
export function selectVideos(found: FoundVideo[], s: Rules, shown: ReadonlySet<string>, now: Date): PickedVideo[] {
  const taken = new Set(shown);
  const byTopic = new Map<string, PickedVideo[]>();
  const better = (a: PickedVideo, b: PickedVideo) =>
    Number(a.source === "youtube") - Number(b.source === "youtube") || b.viewsPerDay - a.viewsPerDay;
  const hits = found.filter((v) => isHit(v, s, now)).map((v) => ({ ...v, viewsPerDay: viewsPerDay(v.views!, v.publishedAt!, now) })).sort(better);
  for (const v of hits) {
    const list = byTopic.get(v.query.topicId) ?? [];
    if (taken.has(videoKey(v)) || list.length >= s.perTopic) continue;
    taken.add(videoKey(v));
    byTopic.set(v.query.topicId, [...list, v]);
  }
  const lists = [...byTopic.values()];
  return [...lists.map((l) => l[0]!).sort(better), ...lists.flatMap((l) => l.slice(1)).sort(better)].slice(0, s.maxPerDigest);
}

// ---------- как прошёл сбор

/** ok — собрано; partial — часть запусков не удалась; failed — не собрано; off — выключено в Настройках. */
export type SourceStatus = "ok" | "partial" | "failed" | "off";
export type SourceReport = { source: SourceId; status: SourceStatus; queries: number; received: number; hits: number; usd: number | null; error: string | null };

/** Площадку не собрали вовсе — нужен запасной YouTube. */
export const missed = (r: SourceReport) => r.status === "failed" || r.status === "off";

/** Пометки выпуска: «⚠️ TikTok сегодня не собран, добавлен запасной YouTube». */
export function digestNotes(list: SourceReport[]): string[] {
  const yt = list.find((r) => r.source === "youtube");
  const tail = !yt ? "" : yt.status === "failed" ? ", запасной YouTube тоже не ответил" : ", добавлен запасной YouTube";
  return list
    .filter((r) => r.source !== "youtube" && r.status !== "ok")
    .map((r) => `⚠️ ${SOURCE_NAMES[r.source]} ${r.status === "partial" ? "собран не полностью" : r.status === "off" ? `выключен в Настройках${tail}` : `сегодня не собран${tail}`}`);
}

// ---------- оценка цены (тикет 39: цены за ролик и за страницу поиска на бесплатном плане)

const PRICE_PER_QUERY: Record<string, (perWord: number) => number> = {
  "xmolodtsov/tiktok-search-scraper": (n) => n * 0.0003,
  "apidojo/tiktok-scraper": (n) => n * 0.0003,
  // 10 свежих роликов ≈ 4 страницы поиска по $0,0045.
  "seemuapps/instagram-keyword-posts-scraper": (n) => n * 0.0015 + Math.ceil(n * 0.4) * 0.0045,
  "apidojo/instagram-scraper": (n) => n * 0.0005,
};
/** У этих сборщиков один запуск = один запрос: предел роликов у них общий на запуск, а хештег не подписан. */
export const oneQueryPerRun = (actor: string) => actor.startsWith("apidojo/");

export function queriesPerRun(actor: string, runItems: number, perWord: number): number {
  return oneQueryPerRun(actor) ? 1 : Math.max(1, Math.floor(runItems / perWord));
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
  if (s.tiktok) add(s.actorTiktok, s.queriesTiktok, s.runItemsTiktok, s.runCapTiktokUsd, true);
  if (s.instagram) add(s.actorInstagram, s.queriesInstagram, s.runItemsInstagram, s.runCapInstagramUsd, s.instagramTags);
  return { usd, maxUsd };
}
