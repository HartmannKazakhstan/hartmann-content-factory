// Цифры аналитики (тикеты 35, 36): только чтение. По каждой Площадке — подписчики сейчас, цифры по дням, цифры Публикаций.
// Чего Площадка не отдала — null, не ноль. Публикацию этот файл не трогает: своих токенов не пишет, доступ истёкшим не помечает.
//
// Сутки у всех Площадок — по времени Лос-Анджелеса, но подписаны по-разному (проверено на наших аккаунтах 24.12.2026):
// Facebook ставит end_time = КОНЕЦ суток, Instagram и Threads — НАЧАЛО суток, YouTube отдаёт дату.
import type { Platform } from "../domain/types.ts";
import { PlatformError } from "./adapter.ts";
import { BUFFER_API } from "./buffer.ts";
import { http, metaError, type Fetch, type HttpResult } from "./http.ts";
import { FB, TH } from "./meta.ts";
import { googleAccessToken, ytError } from "./youtube.ts";

export type Numbers = {
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  /** Репосты; у Threads — репосты + цитаты + «поделились». */
  shares: number | null;
  saves: number | null;
  /** Лайки + комментарии + репосты + сохранения; у Страницы Facebook — готовым числом. */
  engagement: number | null;
  avgWatchSec: number | null;
  avgWatchPct: number | null;
};
export type DayNumbers = Numbers & { day: string; gained: number | null; lost: number | null };
export type PostNumbers = Numbers & { sourceUpdatedAt: string | null };
/** gone — Площадка говорит, что такого поста нет (удалили вручную). */
export type PostResult = { ok: true; stats: PostNumbers } | { ok: false; gone: boolean; error: string };
export type PeriodNumbers = Numbers & { days: number; posts: number | null };
export type PostRef = { externalId: string; publishedAt: string };

export interface StatsSource {
  followers?(): Promise<number | null>;
  /** Полные сутки с from по to включительно («ГГГГ-ММ-ДД»). Нет данных за день — дня нет в ответе. */
  days?(from: string, to: string): Promise<DayNumbers[]>;
  posts?(refs: PostRef[], save: (externalId: string, r: PostResult) => void): Promise<void>;
  /** Сводка аккаунта за последние N дней (Buffer: дневного ряда нет). */
  period?(): Promise<PeriodNumbers | null>;
}

export type StatsDeps = {
  fetch: Fetch;
  secret: (name: string) => string | undefined;
  accountId: string;
  account: string;
  now: () => Date;
  telegramApiUrl: string;
  /** Снимок подписчиков TikTok через Apify (платный, выключатель в Настройках). */
  tiktokFollowers: boolean;
};

const DAY_MS = 86_400_000;
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
export const dayRange = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
const LA = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
/** Последние сутки Площадок, которые уже закончились (в Лос-Анджелесе). */
export const lastFullDay = (now: Date) => addDays(LA.format(now), -1);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : null);
const sum = (...v: (number | null)[]): number | null => {
  const known = v.filter((x) => x !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};
const EMPTY: Numbers = { views: null, reach: null, likes: null, comments: null, shares: null, saves: null, engagement: null, avgWatchSec: null, avgWatchPct: null };
/** Вовлечённость — сумма известных частей; средний досмотр без просмотров не существует. */
function numbers(n: Partial<Numbers>): Numbers {
  const x = { ...EMPTY, ...n };
  x.engagement ??= sum(x.likes, x.comments, x.shares, x.saves);
  if (!x.views) x.avgWatchSec = x.avgWatchPct = null;
  return x;
}
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 240);

function token(d: StatsDeps, names: string[], what: string): string {
  const v = names.map((n) => d.secret(n)).find(Boolean);
  if (!v || !d.accountId) throw new PlatformError(`${what}: нет доступа`, true);
  return v;
}

/** Посты по одному: сбой одного не мешает другим. Доступ истёк — дальше спрашивать нечего. */
async function eachPost(refs: PostRef[], save: (id: string, r: PostResult) => void, read: (ref: PostRef) => Promise<PostNumbers>) {
  for (const ref of refs) {
    try {
      save(ref.externalId, { ok: true, stats: await read(ref) });
    } catch (e) {
      if (e instanceof PlatformError && e.accessExpired) throw e;
      save(ref.externalId, { ok: false, gone: e instanceof GoneError, error: errorText(e) });
    }
  }
}
class GoneError extends PlatformError {}

// ---------- Meta: Facebook, Instagram, Threads

async function meta(d: StatsDeps, url: string, params: Record<string, string>, what: string): Promise<any> {
  const r = await http(d.fetch, `${url}?${new URLSearchParams(params)}`);
  if (r.status === 200 && !r.body?.error) return r.body;
  const e = metaError(r, what);
  if (r.body?.error?.code === 100 && r.body.error.error_subcode === 33) throw new GoneError(e.message);
  throw e;
}
const metric = (body: any, name: string) => (body?.data ?? []).find((x: any) => x.name === name && (x.period === undefined || x.period !== "day" || !(body.data as any[]).some((y) => y.name === name && y.period === "lifetime")));
const total = (body: any, name: string) => num(metric(body, name)?.total_value?.value);
const lifetime = (body: any, name: string) => metric(body, name)?.values?.[0]?.value;
const ms = (v: number | null) => (v === null ? null : v / 1000);

function facebook(d: StatsDeps): StatsSource {
  const t = () => token(d, ["META_PAGE_TOKEN"], "Facebook");
  return {
    followers: async () => num((await meta(d, `${FB}/${d.accountId}`, { fields: "followers_count", access_token: t() }, "Facebook: подписчики")).followers_count),
    days: async (from, to) => {
      const body = await meta(d, `${FB}/${d.accountId}/insights`, {
        metric: "page_daily_follows_unique,page_daily_unfollows_unique,page_media_view,page_total_media_view_unique,page_post_engagements",
        period: "day", since: `${from}`, until: addDays(to, 2), access_token: t(),
      }, "Facebook: цифры по дням");
      const by = new Map<string, Record<string, number | null>>();
      for (const m of body.data ?? []) for (const v of m.values ?? []) {
        const day = addDays(String(v.end_time).slice(0, 10), -1); // end_time — конец суток
        if (day < from || day > to) continue;
        by.set(day, { ...by.get(day), [m.name]: num(v.value) });
      }
      return [...by].map(([day, v]) => ({
        day, gained: v.page_daily_follows_unique ?? null, lost: v.page_daily_unfollows_unique ?? null,
        ...numbers({ views: v.page_media_view ?? null, reach: v.page_total_media_view_unique ?? null, engagement: v.page_post_engagements ?? null }),
      }));
    },
    posts: (refs, save) => {
      const access_token = t();
      return eachPost(refs, save, async (ref) => {
        const b = await meta(d, `${FB}/${d.accountId}_${ref.externalId}/insights`, {
          metric: "post_media_view,post_total_media_view_unique,post_activity_by_action_type,post_video_avg_time_watched", access_token,
        }, "Facebook: цифры поста");
        // Действия, которых не было, Meta в список не кладёт: сам список пришёл — значит, их ноль.
        const act = lifetime(b, "post_activity_by_action_type");
        const did = (k: string) => (act && typeof act === "object" ? num(act[k] ?? 0) : null);
        return {
          ...numbers({ views: num(lifetime(b, "post_media_view")), reach: num(lifetime(b, "post_total_media_view_unique")), likes: did("like"), comments: did("comment"), shares: did("share"), avgWatchSec: ms(num(lifetime(b, "post_video_avg_time_watched"))) }),
          sourceUpdatedAt: null,
        };
      });
    },
  };
}

function instagram(d: StatsDeps): StatsSource {
  // Токен Страницы бессрочный и отвечает на всё нужное (тикет 35); запасной — токен пользователя.
  const t = () => token(d, ["META_PAGE_TOKEN", "META_USER_TOKEN"], "Instagram");
  return {
    followers: async () => num((await meta(d, `${FB}/${d.accountId}`, { fields: "followers_count", access_token: t() }, "Instagram: подписчики")).followers_count),
    days: async (from, to) => {
      const out: DayNumbers[] = [];
      for (const day of dayRange(from, to)) {
        // Метка суток «день, 08:00 UTC» (начало); окно от полуночи до полуночи UTC содержит ровно одну метку.
        const window = { period: "day", metric_type: "total_value", since: String(Date.parse(`${day}T00:00:00Z`) / 1000), until: String(Date.parse(`${addDays(day, 1)}T00:00:00Z`) / 1000), access_token: t() };
        const b = await meta(d, `${FB}/${d.accountId}/insights`, { metric: "reach,views,likes,comments,shares,saves,total_interactions", ...window }, "Instagram: цифры по дням");
        const f = await meta(d, `${FB}/${d.accountId}/insights`, { metric: "follows_and_unfollows", breakdown: "follow_type", ...window }, "Instagram: подписки и отписки");
        const results: any[] | undefined = metric(f, "follows_and_unfollows")?.total_value?.breakdowns?.[0]?.results;
        const kind = (k: string) => (results?.length ? num(results.find((x) => x.dimension_values?.[0] === k)?.value ?? 0) : null);
        const row = {
          day, gained: kind("FOLLOWER"), lost: kind("NON_FOLLOWER"),
          ...numbers({ views: total(b, "views"), reach: total(b, "reach"), likes: total(b, "likes"), comments: total(b, "comments"), shares: total(b, "shares"), saves: total(b, "saves") }),
        };
        if (row.views !== null || row.reach !== null || row.gained !== null) out.push(row);
      }
      return out;
    },
    posts: (refs, save) => {
      const access_token = t();
      return eachPost(refs, save, async (ref) => {
        const b = await meta(d, `${FB}/${ref.externalId}/insights`, { metric: "views,reach,likes,comments,shares,saved,ig_reels_avg_watch_time", access_token }, "Instagram: цифры поста");
        const v = (n: string) => num(lifetime(b, n));
        return { ...numbers({ views: v("views"), reach: v("reach"), likes: v("likes"), comments: v("comments"), shares: v("shares"), saves: v("saved"), avgWatchSec: ms(v("ig_reels_avg_watch_time")) }), sourceUpdatedAt: null };
      });
    },
  };
}

function threads(d: StatsDeps): StatsSource {
  const t = () => token(d, ["THREADS_TOKEN"], "Threads");
  return {
    followers: async () => total(await meta(d, `${TH}/${d.accountId}/threads_insights`, { metric: "followers_count", access_token: t() }, "Threads: подписчики"), "followers_count"),
    days: async (from, to) => {
      const out: DayNumbers[] = [];
      for (const day of dayRange(from, to)) {
        const b = await meta(d, `${TH}/${d.accountId}/threads_insights`, {
          metric: "views,likes,replies,reposts,quotes", since: String(Date.parse(`${day}T00:00:00Z`) / 1000), until: String(Date.parse(`${addDays(day, 1)}T00:00:00Z`) / 1000), access_token: t(),
        }, "Threads: цифры по дням");
        // В окно попадает и хвост прошлых суток — берём только метку этого дня.
        const views = num((metric(b, "views")?.values ?? []).find((v: any) => String(v.end_time).startsWith(day))?.value);
        const n = numbers({ views, likes: total(b, "likes"), comments: total(b, "replies"), shares: sum(total(b, "reposts"), total(b, "quotes")) });
        if (n.views !== null || n.engagement !== null) out.push({ day, gained: null, lost: null, ...n });
      }
      return out;
    },
    posts: (refs, save) => {
      const access_token = t();
      return eachPost(refs, save, async (ref) => {
        const b = await meta(d, `${TH}/${ref.externalId}/insights`, { metric: "views,likes,replies,reposts,quotes,shares", access_token }, "Threads: цифры поста");
        const v = (n: string) => num(lifetime(b, n));
        return { ...numbers({ views: v("views"), likes: v("likes"), comments: v("replies"), shares: sum(v("reposts"), v("quotes"), v("shares")) }), sourceUpdatedAt: null };
      });
    },
  };
}

// ---------- YouTube

function youtube(d: StatsDeps): StatsSource {
  let access: Promise<string> | null = null;
  const get = async (url: string, params: Record<string, string>, what: string): Promise<any> => {
    access ??= googleAccessToken(d);
    const r = await http(d.fetch, `${url}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${await access}` } });
    if (r.status !== 200) throw ytError(r, what);
    return r.body;
  };
  const API = "https://www.googleapis.com/youtube/v3";
  const report = async (params: Record<string, string>, what: string): Promise<Record<string, unknown>[]> => {
    const b = await get("https://youtubeanalytics.googleapis.com/v2/reports", { ids: "channel==MINE", ...params }, what);
    const names: string[] = (b.columnHeaders ?? []).map((h: any) => h.name);
    return (b.rows ?? []).map((row: unknown[]) => Object.fromEntries(names.map((n, i) => [n, row[i]])));
  };
  return {
    followers: async () => {
      const s = (await get(`${API}/channels`, { part: "statistics", mine: "true" }, "YouTube: подписчики")).items?.[0]?.statistics;
      return s?.hiddenSubscriberCount ? null : num(s?.subscriberCount);
    },
    // Последних ~3 дней в ответе нет: они придут в следующие ночи (services/stats.ts перечитывает неделю).
    days: async (from, to) =>
      (await report({ startDate: from, endDate: to, dimensions: "day", metrics: "subscribersGained,subscribersLost,views,averageViewDuration,averageViewPercentage,likes,comments,shares" }, "YouTube: цифры по дням")).map((r) => ({
        day: String(r.day), gained: num(r.subscribersGained), lost: num(r.subscribersLost),
        ...numbers({ views: num(r.views), likes: num(r.likes), comments: num(r.comments), shares: num(r.shares), avgWatchSec: num(r.averageViewDuration), avgWatchPct: num(r.averageViewPercentage) }),
      })),
    posts: async (refs, save) => {
      for (let i = 0; i < refs.length; i += 50) {
        const part = refs.slice(i, i + 50);
        const ids = part.map((p) => p.externalId).join(",");
        // Просмотры, лайки, комментарии — свежие (Data API); досмотр и репосты — из отчётов, с задержкой.
        const items: any[] = (await get(`${API}/videos`, { part: "statistics", id: ids, maxResults: "50" }, "YouTube: цифры видео")).items ?? [];
        const from = part.map((p) => p.publishedAt.slice(0, 10)).sort()[0]!;
        const rows = await report({ startDate: addDays(from, -1), endDate: d.now().toISOString().slice(0, 10), dimensions: "video", filters: `video==${ids}`, metrics: "views,averageViewDuration,averageViewPercentage,shares", sort: "-views", maxResults: "50" }, "YouTube: досмотр видео");
        for (const p of part) {
          const s = items.find((x) => x.id === p.externalId)?.statistics;
          if (!s) {
            save(p.externalId, { ok: false, gone: true, error: "YouTube: видео не найдено" });
            continue;
          }
          const a = rows.find((x) => x.video === p.externalId);
          save(p.externalId, { ok: true, stats: { ...numbers({ views: num(s.viewCount), likes: num(s.likeCount), comments: num(s.commentCount), shares: num(a?.shares), avgWatchSec: num(a?.averageViewDuration), avgWatchPct: num(a?.averageViewPercentage) }), sourceUpdatedAt: null } });
        }
      }
    },
  };
}

// ---------- TikTok: цифры из Buffer, подписчики — открытый профиль через Apify

/** У Buffer 1000 запросов на 30 дней НА ВСЁ, включая публикацию. Осталось меньше — цифры не спрашиваем. */
export const BUFFER_RESERVE = 300;
const BUFFER_BATCH = 25;
export const APIFY_ACTOR = "clockworks/tiktok-profile-scraper";
/** Потолок цены одного запуска: снимок стоит $0,003. */
const APIFY_MAX_USD = "0.02";

function tiktok(d: StatsDeps): StatsSource {
  let left: number | null = null;
  const buffer = async (query: string, variables: object = {}): Promise<HttpResult> => {
    const key = token(d, ["BUFFER_ACCESS_TOKEN"], "TikTok через Buffer");
    if (left !== null && left < BUFFER_RESERVE) throw new PlatformError(`Buffer: осталось ${left} запросов на месяц — бережём их для публикации`);
    const r = await http(d.fetch, BUFFER_API, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ query, variables }) });
    const m = /"30d";\s*r=(\d+)/.exec(r.headers.get("ratelimit") ?? "");
    if (m) left = Number(m[1]);
    if (r.status === 401 || r.status === 403) throw new PlatformError("Buffer: ключ не принят", true);
    return r;
  };
  const fail = (r: HttpResult) => new PlatformError(`Buffer: ${r.body?.errors?.[0]?.message ?? `HTTP ${r.status}`}`.slice(0, 240));
  const values = (list: any[] | null | undefined) => {
    const v = (type: string) => num(list?.find((x) => x.type === type)?.value);
    const views = v("views");
    const reach = v("reach");
    return {
      posts: v("postCount"),
      // Охват у свежих роликов Buffer показывает нулём, хотя просмотры есть, — это «ещё нет», а не ноль.
      ...numbers({ views, reach: reach === 0 && views ? null : reach, likes: v("reactions"), comments: v("comments"), shares: v("shares"), avgWatchSec: v("averageTimeWatched") }),
    };
  };
  return {
    followers: d.tiktokFollowers
      ? async () => {
          const key = d.secret("APIFY_TOKEN");
          if (!key) throw new PlatformError("Apify: не задан токен (Настройки → Ключи)");
          const name = d.account.replace(/^@/, "").trim();
          const q = new URLSearchParams({ timeout: "180", maxTotalChargeUsd: APIFY_MAX_USD, fields: "authorMeta,error" });
          const r = await http(d.fetch, `https://api.apify.com/v2/acts/${APIFY_ACTOR.replace("/", "~")}/run-sync-get-dataset-items?${q}`, {
            method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
            body: JSON.stringify({ profiles: [name], resultsPerPage: 1, profileSorting: "latest" }),
          }, 240_000);
          if (r.status !== 200 && r.status !== 201) throw new PlatformError(`Apify: ${r.body?.error?.message ?? `HTTP ${r.status}`}`.slice(0, 240));
          const item = (Array.isArray(r.body) ? r.body : []).find((x: any) => String(x?.authorMeta?.name ?? "").toLowerCase() === name.toLowerCase());
          const fans = num(item?.authorMeta?.fans);
          if (fans === null) throw new PlatformError(`Apify: профиль TikTok @${name} не прочитан${r.body?.[0]?.error ? ` (${r.body[0].error})` : ""}`.slice(0, 240));
          return fans;
        }
      : undefined,
    posts: async (refs, save) => {
      for (let i = 0; i < refs.length; i += BUFFER_BATCH) {
        let part = refs.slice(i, i + BUFFER_BATCH);
        while (part.length) {
          const vars = Object.fromEntries(part.map((p, n) => [`i${n}`, p.externalId]));
          const r = await buffer(`query Stats(${part.map((_, n) => `$i${n}: PostId!`).join(", ")}) { ${part.map((_, n) => `p${n}: post(input: { id: $i${n} }) { id metricsUpdatedAt metrics { type value } }`).join(" ")} }`, vars);
          // Один пропавший пост роняет весь ответ: убираем его и спрашиваем остальных снова.
          const lost = new Set((r.body?.errors ?? []).filter((e: any) => e.extensions?.code === "NOT_FOUND").map((e: any) => String(e.path?.[0])));
          const gone = part.filter((_, n) => lost.has(`p${n}`));
          if (gone.length) {
            for (const p of gone) save(p.externalId, { ok: false, gone: true, error: "Buffer: пост не найден" });
            part = part.filter((p) => !gone.includes(p));
            continue;
          }
          if (r.status !== 200 || r.body?.errors?.length || !r.body?.data) throw fail(r);
          part.forEach((p, n) => {
            const post = r.body.data[`p${n}`];
            const at = post?.metricsUpdatedAt ? new Date(post.metricsUpdatedAt).toISOString() : null;
            // Пока Buffer не сходил за цифрами после выхода, он отдаёт заготовку из нулей.
            const fresh = at !== null && at > p.publishedAt;
            const { posts: _posts, ...stats } = values(fresh ? post.metrics : null);
            save(p.externalId, { ok: true, stats: { ...stats, sourceUpdatedAt: fresh ? at : null } });
          });
          break;
        }
      }
    },
    // Цифры роликов канала, вышедших за 30 дней (больше бесплатный Buffer не даёт), включая выпущенные мимо сервиса.
    period: async () => {
      const orgs = await buffer("query { account { organizations { id } } }");
      const list: { id: string }[] = orgs.body?.data?.account?.organizations ?? [];
      if (!list.length) throw fail(orgs);
      const end = d.now();
      for (const o of list) {
        const r = await buffer("query Sum($i: AggregatedPostMetricsInput!) { aggregatedPostMetrics(input: $i) { metrics { type value } } }", {
          i: { organizationId: o.id, channelIds: [d.accountId], startDateTime: new Date(end.getTime() - 30 * DAY_MS).toISOString(), endDateTime: end.toISOString() },
        });
        const m = r.body?.data?.aggregatedPostMetrics?.metrics;
        if (m) return { days: 30, ...values(m) };
        if (o === list[list.length - 1]) throw fail(r);
      }
      return null;
    },
  };
}

// ---------- Telegram-канал: пока отложен (22.12.2026); подключат — пойдёт снимок числа участников

function telegram(d: StatsDeps): StatsSource {
  return {
    followers: async () => {
      const key = d.secret("TELEGRAM_BOT_TOKEN");
      if (!key) throw new PlatformError("Telegram: не задан токен бота");
      const r = await http(d.fetch, `${d.telegramApiUrl}/bot${key}/getChatMemberCount?${new URLSearchParams({ chat_id: d.accountId })}`);
      if (!r.body?.ok) throw new PlatformError(`Telegram: ${r.body?.description ?? `HTTP ${r.status}`}`.slice(0, 240));
      return num(r.body.result);
    },
  };
}

const SOURCES: Record<Platform, (d: StatsDeps) => StatsSource> = { facebook, instagram, threads, youtube, tiktok, telegram };
export const statsSource = (p: Platform, d: StatsDeps): StatsSource => SOURCES[p](d);
