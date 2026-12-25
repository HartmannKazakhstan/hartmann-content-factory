// Сборщики чужих роликов для Подборки идей (тикеты 39, 40): TikTok и Instagram — акторы Apify, YouTube — официальный поиск.
// Каждый сборщик описан тут целиком: чем спросить и как прочитать ответ. Сменить сборщик — выбрать другой в Настройках.
import { oneQueryPerRun, queriesPerRun, type FoundVideo, type Query } from "../domain/digest.ts";
import type { IdeasSettings } from "../domain/settings.ts";
import { PlatformError, failure } from "./adapter.ts";
import { http, sleep, type HttpResult } from "./http.ts";
import { googleAccessToken, ytError, type Deps } from "./youtube.ts";

export type ScrapeResult = {
  videos: FoundVideo[];
  /** Сколько роликов пришло (вместе с фото и старыми). */
  received: number;
  /** Удалось запусков / всего. */
  good: number;
  runs: number;
  runIds: string[];
  errors: string[];
};

// ---------- Apify

const APIFY = "https://api.apify.com/v2";
/** Сколько актору можно работать, с. Обычно хватает минуты. */
const RUN_TIMEOUT_SEC = 600;
const POLL_FAILS = 5;
const BUSY = ["READY", "RUNNING", "TIMING-OUT", "ABORTING"];

type ApifyDeps = Deps & { now: () => Date; pollDelayMs?: number };

function auth(d: Deps): Record<string, string> {
  const key = d.secret("APIFY_TOKEN");
  if (!key) throw new PlatformError("Apify: не задан токен (Настройки → Ключи)");
  return { authorization: `Bearer ${key}`, "content-type": "application/json" };
}
/** Успешный код без нужных полей — сбой разбора у нас, а не отказ Apify: говорим об этом прямо. */
const apifyError = (r: HttpResult, what: string) =>
  new PlatformError(`Apify: ${r.body?.error?.message ?? (r.status < 300 ? `не удалось разобрать ответ — ${what}` : `HTTP ${r.status}`)}`.slice(0, 240));

/**
 * Один запуск актора с пределом суммы. Старт не повторяем: оборвалась связь — запуск мог начаться и уже стоит денег.
 * Ролики забираем и у неудачного запуска: они оплачены.
 */
async function runActor(d: ApifyDeps, actor: string, input: object, capUsd: number, onStart: (id: string) => void): Promise<{ rows: any[]; problem: string | null; said: string }> {
  const headers = auth(d);
  const get = (path: string, init: RequestInit = {}) => http(d.fetch, `${APIFY}/${path}`, { headers, ...init }, 90_000);
  const q = new URLSearchParams({ maxTotalChargeUsd: String(capUsd), timeout: String(RUN_TIMEOUT_SEC), waitForFinish: "60" });
  const start = await get(`acts/${actor.replace("/", "~")}/runs?${q}`, { method: "POST", body: JSON.stringify(input) });
  let run = start.body?.data;
  if (start.status >= 300 || !run?.id) throw apifyError(start, "запуск мог начаться и списать деньги, проверьте его в Apify");
  onStart(String(run.id));
  const deadline = d.now().getTime() + (RUN_TIMEOUT_SEC + 120) * 1000;
  let fails = 0;
  while (BUSY.includes(run.status)) {
    if (d.now().getTime() > deadline) {
      await get(`actor-runs/${run.id}/abort`, { method: "POST" }).catch(() => null);
      run = { ...run, status: "не закончился вовремя" };
      break;
    }
    try {
      const r = await get(`actor-runs/${run.id}?waitForFinish=60`);
      if (r.status !== 200 || !r.body?.data) throw apifyError(r, "состояние запуска неизвестно");
      run = r.body.data;
      fails = 0;
    } catch (e) {
      if (++fails >= POLL_FAILS) throw e;
      await sleep(d.pollDelayMs ?? 5000);
    }
  }
  const items = await get(`datasets/${run.defaultDatasetId}/items?clean=true&limit=1000`);
  if (items.status !== 200 || !Array.isArray(items.body)) throw apifyError(items, "ролики остались в Apify");
  const said = str(run.statusMessage).slice(0, 160);
  return { rows: items.body, problem: run.status === "SUCCEEDED" ? null : `запуск ${run.status}${said && `: ${said}`}`, said };
}

/** Списано за запуски, $. Apify считает с задержкой, поэтому спрашиваем в самом конце сбора. */
export async function runsCost(d: Deps, runIds: string[]): Promise<number | null> {
  let sum = 0;
  for (const id of runIds) {
    const r = await http(d.fetch, `${APIFY}/actor-runs/${id}`, { headers: auth(d) }, 30_000);
    const usd = num(r.body?.data?.usageTotalUsd);
    if (usd === null) return null;
    sum += usd;
  }
  return Math.round(sum * 10_000) / 10_000;
}

/** Расход кредита Apify за месяц: потрачено и предел тарифа. */
export async function apifyCredit(d: Deps): Promise<{ usedUsd: number; maxUsd: number } | null> {
  const r = await http(d.fetch, `${APIFY}/users/me/limits`, { headers: auth(d) }, 30_000);
  const usedUsd = num(r.body?.data?.current?.monthlyUsageUsd);
  const maxUsd = num(r.body?.data?.limits?.maxMonthlyUsageUsd);
  return usedUsd === null || maxUsd === null ? null : { usedUsd, maxUsd };
}

// ---------- форматы сборщиков

type Fields = Omit<FoundVideo, "source" | "query">;
type Scraper = {
  input: (qs: Query[], s: Pick<IdeasSettings, "perWord" | "freshDays">) => object;
  read: (row: any) => Fields | null;
  /** Каким запросом найден ролик (у сборщиков «один запуск — один запрос» не нужно). */
  keyword?: (row: any) => string;
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const link = (v: unknown): string | null => (typeof v === "string" && v.startsWith("https://") ? v : null);
const date = (v: unknown): string | null => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);
const tags = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x).map((x) => `#${x.replace(/^#/, "")}`).slice(0, 30) : []);
const range = (days: number) => (days <= 7 ? "THIS_WEEK" : "THIS_MONTH");

/** apidojo и xmolodtsov отдают TikTok в одном виде. */
function readTiktok(r: any): Fields | null {
  const url = link(r?.postPage);
  if (!r?.id || !url) return null;
  return {
    externalId: String(r.id), url, caption: str(r.title), hashtags: tags(r.hashtags), author: str(r.channel?.username),
    views: num(r.views), likes: num(r.likes), comments: num(r.comments), shares: num(r.shares),
    durationSec: num(r.video?.duration), publishedAt: date(r.uploadedAtFormatted) ?? (num(r.uploadedAt) ? new Date(r.uploadedAt * 1000).toISOString() : null),
    coverUrl: link(r.video?.cover) ?? link(r.video?.thumbnail),
    subtitles: (Array.isArray(r.subtitleInformation) ? r.subtitleInformation : [])
      .filter((x: any) => link(x?.url) && /vtt/i.test(str(x.caption_format) || "webvtt"))
      .map((x: any) => ({ lang: str(x.language_code) || str(x.lang), url: x.url })),
    mediaUrl: null, // прямая ссылка на видео закрыта (тикет 39)
  };
}

export const SCRAPER_FORMATS: Record<string, Scraper> = {
  "xmolodtsov/tiktok-search-scraper": {
    input: (qs, s) => ({ keywords: qs.map((q) => q.text), dateRange: range(s.freshDays), maxItemsPerKeyword: s.perWord, maxItems: qs.length * s.perWord }),
    read: readTiktok,
    keyword: (r) => str(r.keyword) || str(r.inputSource),
  },
  "apidojo/tiktok-scraper": {
    input: ([q], s) => (q!.tag ? { hashtags: [q!.text.replace(/^#/, "")], maxItems: s.perWord } : { keywords: [q!.text], dateRange: range(s.freshDays), maxItems: s.perWord }),
    read: readTiktok,
  },
  "seemuapps/instagram-keyword-posts-scraper": {
    input: (qs, s) => ({ keywords: qs.map((q) => q.text), maxPostsPerKeyword: s.perWord, dateFrom: `${s.freshDays} days` }),
    read: (r) => {
      const url = link(r?.url);
      const id = r?.shortcode || r?.postId;
      if (!id || !url) return null;
      return {
        externalId: String(id), url, caption: str(r.caption), hashtags: tags(r.hashtags), author: str(r.ownerUsername),
        views: num(r.playCount), likes: num(r.likeCount), comments: num(r.commentCount), shares: null,
        durationSec: num(r.videoDuration), publishedAt: date(r.takenAt), coverUrl: link(r.displayUrl), subtitles: [], mediaUrl: link(r.videoUrl),
      };
    },
    keyword: (r) => str(r.keyword),
  },
  "apidojo/instagram-scraper": {
    input: ([q], s) => ({
      ...(q!.tag ? { startUrls: [`https://www.instagram.com/explore/tags/${encodeURIComponent(q!.text.replace(/^#/, ""))}`], getReels: true } : { keywords: [q!.text] }),
      until: `${s.freshDays} days`, maxItems: s.perWord,
    }),
    read: (r) => {
      const url = link(r?.url);
      if (!r?.code || !url) return null;
      return {
        externalId: String(r.code), url, caption: str(r.caption), hashtags: tags(str(r.caption).match(/#[\p{L}\p{N}_]+/gu)), author: str(r.owner?.username),
        views: num(r.video?.playCount), likes: num(r.likeCount), comments: num(r.commentCount), shares: null,
        durationSec: num(r.video?.duration), publishedAt: date(r.createdAt), coverUrl: link(r.image?.url), subtitles: [], mediaUrl: link(r.video?.url),
      };
    },
  },
};

/** Служебная строка вместо ролика: «ничего не нашлось», «лимит исчерпан». */
const service = (r: any) => !r || r.noResults || r.error || r.recordType === "notice" || r.type === "notice";

const key = (s: string) => s.trim().toLowerCase();
/** Запрос по подписи сборщика; хештег он мог вернуть без «#». */
function queryOf(qs: Query[], keyword: string | undefined): Query | undefined {
  if (keyword === undefined || qs.length === 1) return qs[0];
  const k = key(keyword);
  return qs.find((q) => key(q.text) === k) ?? qs.find((q) => key(q.text).replace(/^#/, "") === k.replace(/^#/, ""));
}

/**
 * Собрать Площадку: запросы делятся на запуски по лимиту роликов. Сбой одного запуска другим не мешает.
 * Пустой ответ целого запуска — тоже «не собрано»: так бесплатный сборщик сообщает об исчерпанном лимите (тикет 39).
 */
export async function scrape(d: ApifyDeps, source: "tiktok" | "instagram", queries: Query[], s: IdeasSettings): Promise<ScrapeResult> {
  const [actor, items, cap] = source === "tiktok" ? [s.actorTiktok, s.runItemsTiktok, s.runCapTiktokUsd] : [s.actorInstagram, s.runItemsInstagram, s.runCapInstagramUsd];
  const out: ScrapeResult = { videos: [], received: 0, good: 0, runs: 0, runIds: [], errors: [] };
  const format = SCRAPER_FORMATS[actor];
  if (!format) return { ...out, runs: 1, errors: [`сборщик ${actor} не поддерживается — выберите другой в Настройках`] };
  // Запрошено на слово больше, чем отдаёт запуск, — просим сколько можно.
  const perWord = Math.min(s.perWord, items);
  const size = queriesPerRun(actor, items, perWord);
  let quiet = 0;
  for (let i = 0; i < queries.length; i += size) {
    const qs = queries.slice(i, i + size);
    out.runs++;
    try {
      const { rows, problem, said } = await runActor(d, actor, format.input(qs, { perWord, freshDays: s.freshDays }), cap, (id) => out.runIds.push(id));
      const good = rows.filter((r) => !service(r));
      out.received += good.length;
      let read = 0;
      for (const r of good) {
        const f = format.read(r);
        const query = queryOf(qs, oneQueryPerRun(actor) ? undefined : format.keyword?.(r));
        if (!f || !query) continue;
        read++;
        out.videos.push({ source, ...f, query });
      }
      if (!good.length) {
        const why = rows.map((r) => str(r?.message) || str(r?.notice)).find(Boolean)?.slice(0, 160) || said;
        // Один запуск — один запрос: редкое слово бывает пустым и без сбоя. Сбой — если пусты все.
        if (!problem && oneQueryPerRun(actor)) quiet++;
        else out.errors.push(problem ?? `пустой ответ — лимит запусков исчерпан или ничего не нашлось${why && ` (${why})`}`);
      } else if (!read) out.errors.push("ответ сборщика не разобран — изменился формат");
      else {
        out.good++;
        if (problem) out.errors.push(problem);
      }
    } catch (e) {
      out.errors.push(failure(e).error);
    }
  }
  if (!out.good && quiet) out.errors.push("все запросы вернулись пустыми");
  return out;
}

// ---------- YouTube: официальный поиск, бесплатно, звук не скачиваем

const YT = "https://www.googleapis.com/youtube/v3";

/** «PT1M5S» → 65. */
export function isoSeconds(v: unknown): number | null {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(str(v));
  return m ? Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) : null;
}

/** english — у английских слов регион не ограничиваем, остальным — Казахстан (тикет 19). */
export async function searchYoutube(d: ApifyDeps, queries: Query[], s: Pick<IdeasSettings, "perWord" | "freshDays">, english: ReadonlySet<string>): Promise<ScrapeResult> {
  const out: ScrapeResult = { videos: [], received: 0, good: 0, runs: queries.length, runIds: [], errors: [] };
  const found = new Map<string, Query>();
  let headers: Record<string, string>;
  try {
    headers = { authorization: `Bearer ${await googleAccessToken(d)}` };
  } catch (e) {
    return { ...out, errors: [failure(e).error] };
  }
  const after = new Date(d.now().getTime() - s.freshDays * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z");
  for (const q of queries) {
    const p = new URLSearchParams({ part: "id", type: "video", order: "viewCount", videoDuration: "short", publishedAfter: after, maxResults: String(s.perWord), q: q.text });
    if (!english.has(q.text)) p.set("regionCode", "KZ");
    try {
      const r = await http(d.fetch, `${YT}/search?${p}`, { headers }, 30_000);
      if (r.status !== 200) throw ytError(r, "поиск YouTube");
      out.good++;
      for (const it of r.body?.items ?? []) if (it?.id?.videoId && !found.has(it.id.videoId)) found.set(it.id.videoId, q);
    } catch (e) {
      out.errors.push(failure(e).error);
    }
  }
  const ids = [...found.keys()];
  for (let i = 0; i < ids.length; i += 50) {
    try {
      const r = await http(d.fetch, `${YT}/videos?${new URLSearchParams({ part: "snippet,statistics,contentDetails", id: ids.slice(i, i + 50).join(",") })}`, { headers }, 30_000);
      if (r.status !== 200) throw ytError(r, "цифры YouTube");
      for (const v of r.body?.items ?? []) {
        const n = (x: unknown) => (x === undefined ? null : num(Number(x)));
        const th = v.snippet?.thumbnails ?? {};
        out.received++;
        out.videos.push({
          source: "youtube", externalId: v.id, url: `https://www.youtube.com/watch?v=${v.id}`, caption: [str(v.snippet?.title), str(v.snippet?.description)].filter(Boolean).join("\n"),
          hashtags: tags(v.snippet?.tags), author: str(v.snippet?.channelTitle), views: n(v.statistics?.viewCount), likes: n(v.statistics?.likeCount),
          comments: n(v.statistics?.commentCount), shares: null, durationSec: isoSeconds(v.contentDetails?.duration), publishedAt: date(v.snippet?.publishedAt),
          coverUrl: link((th.high ?? th.medium ?? th.default)?.url), subtitles: [], mediaUrl: null, query: found.get(v.id)!,
        });
      }
    } catch (e) {
      out.errors.push(failure(e).error);
    }
  }
  if (ids.length && !out.received) out.good = 0; // без цифр роликов отбирать нечего
  return out;
}
