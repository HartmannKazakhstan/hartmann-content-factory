// Сбор цифр аналитики (тикет 36): раз в сутки, с 05:00 по Астане (после ночной копии, до утреннего Отчёта).
// Площадки — по очереди, у каждой свой итог в stat_runs: сбой одной не мешает другим. Повтор за тот же день
// дополняет недостающее и не плодит строк. Сбор только читает: статусы Публикаций и подключений не меняет.
import { PLATFORM_NAMES } from "../domain/settings.ts";
import { localDayStart, localParts } from "../domain/slots.ts";
import { PLATFORMS, type Platform } from "../domain/types.ts";
import { failure } from "../platforms/adapter.ts";
import { addDays, lastFullDay, statsSource, type Numbers, type PostRef, type StatsSource } from "../platforms/stats.ts";
import { iso, type Ctx } from "./context.ts";
import { getConnection } from "./platforms.ts";
import { getSection } from "./settings.ts";

/** Начало сбора — 05:00 по Астане (минуты от полуночи). */
export const COLLECT_AT_MIN = 5 * 60;
export const MAX_ATTEMPTS = 3;
const RETRY_MS = 30 * 60_000;
/** «Идёт» дольше — оборвалось (служба перезапускалась). */
const STALE_MS = 30 * 60_000;
/** Первый раз берём историю за 4 недели; потом каждую ночь перечитываем неделю — YouTube отстаёт на ~3 дня. */
const HISTORY_DAYS = 28;
const RECHECK_DAYS = 7;
/** Публикации моложе — каждую ночь, старше — раз в неделю (лимиты запросов, прежде всего Buffer). */
const NIGHTLY_POST_DAYS = 30;
const OLD_POST_EVERY_DAYS = 7;
const DAY_MS = 86_400_000;

type RunRow = { platform: Platform; taken_on: string; status: "running" | "ok" | "partial" | "error"; attempts: number; started_at: string; finished_at: string | null; error: string | null };

const COLS = ["views", "reach", "likes", "comments", "shares", "saves", "engagement", "avg_watch_sec", "avg_watch_pct"] as const;
const vals = (n: Numbers) => [n.views, n.reach, n.likes, n.comments, n.shares, n.saves, n.engagement, n.avgWatchSec, n.avgWatchPct];

/** Вставить или дополнить строку: пустое значение не затирает уже полученное. */
function put(ctx: Ctx, table: string, key: Record<string, string | number>, data: Record<string, string | number | null>) {
  const cols = [...Object.keys(key), ...Object.keys(data)];
  ctx.db
    .prepare(
      `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})
       ON CONFLICT (${Object.keys(key).join(", ")}) DO UPDATE SET ${Object.keys(data).map((c) => `${c} = COALESCE(excluded.${c}, ${table}.${c})`).join(", ")}`,
    )
    .run(...Object.values(key), ...Object.values(data));
}
const numberCols = (n: Numbers) => Object.fromEntries(COLS.map((c, i) => [c, vals(n)[i]!])) as Record<string, number | null>;

const has = (ctx: Ctx, table: string, p: Platform, takenOn: string) => !!ctx.db.prepare(`SELECT 1 FROM ${table} WHERE platform = ? AND taken_on = ?`).get(p, takenOn);

/** Вышедшие Публикации, которым сегодня нужен снимок. */
function postsDue(ctx: Ctx, p: Platform, takenOn: string): (PostRef & { id: number })[] {
  const rows = ctx.db
    .prepare(
      `SELECT p.id, p.external_id, p.published_at, (SELECT MAX(taken_on) FROM stat_posts s WHERE s.publication_id = p.id) AS last
       FROM publications p WHERE p.platform = ? AND p.status = 'published' AND p.external_id IS NOT NULL AND p.published_at IS NOT NULL ORDER BY p.id DESC`,
    )
    .all(p) as { id: number; external_id: string; published_at: string; last: string | null }[];
  const young = ctx.now().getTime() - NIGHTLY_POST_DAYS * DAY_MS;
  return rows
    .filter((r) => (!r.last ? true : Date.parse(r.published_at) >= young ? r.last < takenOn : r.last <= addDays(takenOn, -OLD_POST_EVERY_DAYS)))
    .map((r) => ({ id: r.id, externalId: r.external_id, publishedAt: r.published_at }));
}

function sourceFor(ctx: Ctx, p: Platform): StatsSource {
  const c = getConnection(ctx, p)!;
  return statsSource(p, {
    fetch: ctx.fetch, secret: (n) => ctx.secrets.get(n), accountId: c.account_id, account: c.account, now: ctx.now,
    telegramApiUrl: ctx.config.telegramApiUrl, tiktokFollowers: getSection(ctx, "report").tiktokFollowers,
  });
}

/** Снять цифры одной Площадки. Каждый шаг сам по себе: не вышли подписчики — цифры по дням всё равно сохранятся. */
async function collect(ctx: Ctx, p: Platform, takenOn: string): Promise<{ status: "ok" | "partial" | "error"; error: string | null }> {
  const src = sourceFor(ctx, p);
  const errors: string[] = [];
  let good = 0;
  const step = async (fn: () => Promise<void>) => {
    try {
      await fn();
      good++;
    } catch (e) {
      errors.push(failure(e).error);
    }
  };
  // Уже снятое сегодня второй раз не спрашиваем: подписчики TikTok — платный запуск.
  if (src.followers) await step(async () => {
    if (has(ctx, "stat_followers", p, takenOn)) return;
    const n = await src.followers!();
    if (n === null) throw new Error("подписчики не пришли");
    put(ctx, "stat_followers", { platform: p, taken_on: takenOn }, { followers: n, taken_at: iso(ctx.now()) });
  });
  if (src.days) await step(async () => {
    const to = lastFullDay(ctx.now());
    const last = (ctx.db.prepare("SELECT MAX(day) AS d FROM stat_days WHERE platform = ?").get(p) as { d: string | null }).d;
    const oldest = addDays(to, 1 - HISTORY_DAYS);
    const recheck = last ? addDays(last < to ? last : to, 1 - RECHECK_DAYS) : oldest;
    for (const d of await src.days!(recheck > oldest ? recheck : oldest, to)) {
      put(ctx, "stat_days", { platform: p, day: d.day }, { gained: d.gained, lost: d.lost, ...numberCols(d), updated_at: iso(ctx.now()) });
    }
  });
  if (src.posts) await step(async () => {
    const refs = postsDue(ctx, p, takenOn);
    if (!refs.length) return;
    const ids = new Map(refs.map((r) => [r.externalId, r.id]));
    const failed: string[] = [];
    let gone = 0;
    await src.posts!(refs, (externalId, r) => {
      if (r.ok) {
        put(ctx, "stat_posts", { publication_id: ids.get(externalId)!, taken_on: takenOn }, { platform: p, external_id: externalId, ...numberCols(r.stats), source_updated_at: r.stats.sourceUpdatedAt, taken_at: iso(ctx.now()) });
      } else if (r.gone) gone++;
      else failed.push(r.error);
    });
    // Пост удалили вручную — не сбой. Но если «нет» ни одного из нескольких, дело, скорее всего, в доступе.
    if (gone > 1 && gone === refs.length) throw new Error(`Площадка не нашла ни одной из ${gone} Публикаций`);
    if (failed.length) throw new Error(`Публикаций без цифр: ${failed.length} из ${refs.length} — ${failed[0]}`);
  });
  if (src.period) await step(async () => {
    if (has(ctx, "stat_periods", p, takenOn)) return;
    const s = await src.period!();
    if (s) put(ctx, "stat_periods", { platform: p, taken_on: takenOn }, { days: s.days, posts: s.posts, ...numberCols(s), taken_at: iso(ctx.now()) });
  });
  return { status: !errors.length ? "ok" : good ? "partial" : "error", error: errors.length ? errors.join("; ").slice(0, 600) : null };
}

/** День снимка, если уже пора (после 05:00 по Астане), иначе null. */
export function collectDay(now: Date): string | null {
  return now.getTime() >= localDayStart(now) + COLLECT_AT_MIN * 60_000 ? localParts(now).key : null;
}

function runDue(ctx: Ctx, p: Platform, takenOn: string): boolean {
  if (getConnection(ctx, p)?.status !== "connected") return false;
  const r = ctx.db.prepare("SELECT * FROM stat_runs WHERE platform = ? AND taken_on = ?").get(p, takenOn) as RunRow | undefined;
  if (!r) return true;
  if (r.status === "ok" || r.attempts >= MAX_ATTEMPTS) return false;
  const since = Date.parse(r.status === "running" ? r.started_at : (r.finished_at ?? r.started_at));
  return ctx.now().getTime() - since >= (r.status === "running" ? STALE_MS : RETRY_MS);
}

/** Работник раз в минуту: снять цифры Площадок, у которых сегодня их ещё нет; неудачу повторить через 30 минут, до 3 раз. */
export async function statsTick(ctx: Ctx): Promise<string[]> {
  const out: string[] = [];
  if (ctx.config.platformsFake || !getSection(ctx, "report").collect) return out;
  const takenOn = collectDay(ctx.now());
  if (!takenOn) return out;
  for (const p of PLATFORMS) {
    if (!runDue(ctx, p, takenOn)) continue;
    ctx.secrets.reload(); // токены могла продлить или записать другая служба
    ctx.db
      .prepare(
        `INSERT INTO stat_runs (platform, taken_on, status, started_at) VALUES (?, ?, 'running', ?)
         ON CONFLICT (platform, taken_on) DO UPDATE SET status = 'running', attempts = attempts + 1, started_at = excluded.started_at, finished_at = NULL`,
      )
      .run(p, takenOn, iso(ctx.now()));
    let r: Awaited<ReturnType<typeof collect>>;
    try {
      r = await collect(ctx, p, takenOn);
    } catch (e) {
      r = { status: "error", error: failure(e).error };
    }
    ctx.db.prepare("UPDATE stat_runs SET status = ?, error = ?, finished_at = ? WHERE platform = ? AND taken_on = ?").run(r.status, r.error, iso(ctx.now()), p, takenOn);
    out.push(`${PLATFORM_NAMES[p]} за ${takenOn}: ${r.status === "ok" ? "снято" : r.status === "partial" ? `снято не всё — ${r.error}` : `не снято — ${r.error}`}`);
  }
  return out;
}

// ---------- для панели: как прошли последние ночи

export type StatsView = {
  at: string;
  days: string[];
  rows: {
    platform: Platform;
    connected: boolean;
    followers: number | null;
    nights: Record<string, { status: RunRow["status"]; at: string; posts: number; error: string | null }>;
  }[];
};

export function statsView(ctx: Ctx): StatsView {
  const today = collectDay(ctx.now()) ?? addDays(localParts(ctx.now()).key, -1);
  const days = [0, 1, 2, 3].map((n) => addDays(today, -n));
  const runs = ctx.db.prepare("SELECT * FROM stat_runs WHERE taken_on >= ?").all(days[days.length - 1]!) as RunRow[];
  const posts = ctx.db.prepare("SELECT platform, taken_on, COUNT(*) AS n FROM stat_posts WHERE taken_on >= ? GROUP BY platform, taken_on").all(days[days.length - 1]!) as { platform: Platform; taken_on: string; n: number }[];
  return {
    at: "05:00",
    days,
    rows: PLATFORMS.map((p) => ({
      platform: p,
      connected: getConnection(ctx, p)?.status === "connected",
      followers: (ctx.db.prepare("SELECT followers FROM stat_followers WHERE platform = ? ORDER BY taken_on DESC LIMIT 1").get(p) as { followers: number } | undefined)?.followers ?? null,
      nights: Object.fromEntries(runs.filter((r) => r.platform === p).map((r) => [r.taken_on, {
        status: r.status, at: r.finished_at ?? r.started_at, error: r.error,
        posts: posts.find((x) => x.platform === p && x.taken_on === r.taken_on)?.n ?? 0,
      }])),
    })),
  };
}
