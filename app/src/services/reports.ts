// Отчёты аналитики (тикет 37): цифры за любой период из снимков (тикет 36), выпуск по расписанию из Настроек,
// разбор ИИ, сводка Админам и досчёт опоздавших цифр. Площадки не спрашивает, Публикации не меняет.
import { addDays, atLocal, isDay, localDay } from "../domain/notes.ts";
import {
  MEDIAN_MIN, MEDIAN_POSTS, NO_CELL, RECOUNT_DAYS, REPORT_KINDS, VIRAL_AGE_DAYS, VIRAL_AGE_LAST,
  cell, compareDays, dueReport, median, periodFor, periodOf, pickFocus, previousPeriod, reportPath, reportSummary, reportTitle, sumKnown, totalCell,
  type Metrics, type Period, type PlatformRow, type ReportData, type ReportKind, type ReportPost, type Review,
} from "../domain/report.ts";
import { TextsError } from "../domain/texts.ts";
import { PLATFORMS, type Platform } from "../domain/types.ts";
import { dayRange } from "../platforms/stats.ts";
import { reviewPost } from "./ai.ts";
import { iso, type Ctx } from "./context.ts";
import { hitLines, noteHits } from "./hits.ts";
import { deliver } from "./notifications.ts";
import { UserError, activePeople } from "./people.ts";
import { getConnection } from "./platforms.ts";
import { getSection } from "./settings.ts";
import { MAX_ATTEMPTS } from "./stats.ts";
import { thumbsOf, type Thumb } from "./thumbs.ts";

type Num = number | null;
const METRICS = ["views", "reach", "engagement"] as const;
type DayRow = { day: string; gained: Num; lost: Num; views: Num; reach: Num; engagement: Num; avg_watch_sec: Num };
type Snap = { views: Num; reach: Num; engagement: Num; avg_watch_sec: Num };

/** Threads и TikTok не говорят, сколько пришло и ушло: чистый прирост — разница снимков подписчиков. */
const NET_ONLY: Platform[] = ["threads", "tiktok", "telegram"];
/** Дневного ряда аккаунта нет: цифры за день — разница накопленных цифр Публикаций (Buffer). */
const FROM_POSTS: Platform[] = ["tiktok"];
/** Выпуск ждёт ночной сбор, но не дольше 2 часов. */
const WAIT_STATS_MIN = 120;
/** Больше разборов за один выпуск не заказываем. */
const REVIEWS_PER_RUN = 5;
const REVIEW_ATTEMPTS = 3;

// ---------- цифры Площадки за период

/** Подписчики по снимку дня; для недели и месяца пропущенную ночь заменяет снимок до 2 дней раньше. */
function followersOn(ctx: Ctx, p: Platform, day: string, slack: number): Num {
  const r = ctx.db.prepare("SELECT followers FROM stat_followers WHERE platform = ? AND taken_on <= ? AND taken_on >= ? ORDER BY taken_on DESC LIMIT 1").get(p, day, addDays(day, -slack)) as { followers: number } | undefined;
  return r?.followers ?? null;
}

/** Снимок дня D сделан утром, поэтому прирост за период — снимок после него минус снимок его первого утра. */
function netBySnapshots(ctx: Ctx, p: Platform, x: Period): Num {
  const slack = x.from === x.to ? 0 : 2;
  const [a, b] = [followersOn(ctx, p, x.from, slack), followersOn(ctx, p, addDays(x.to, 1), slack)];
  return a === null || b === null ? null : b - a;
}

type PubRow = { id: number; video_id: number; platform: Platform; published_at: string; url: string | null; title: string };
function publications(ctx: Ctx, p: Platform, before: string, limit = -1): PubRow[] {
  return ctx.db
    .prepare(
      `SELECT p.id, p.video_id, p.platform, p.published_at, p.url, v.title FROM publications p JOIN videos v ON v.id = p.video_id
       WHERE p.platform = ? AND p.status = 'published' AND p.published_at IS NOT NULL AND p.published_at < ? ORDER BY p.published_at DESC, p.id DESC LIMIT ?`,
    )
    .all(p, before, limit) as PubRow[];
}
const startOf = (day: string) => iso(atLocal(day, 0));
const publishedDay = (r: { published_at: string }) => localDay(new Date(r.published_at));

/**
 * Buffer обновляет цифры раз в сутки около 09:00 по Астане и говорит когда. Прирост за период — последнее
 * обновление до конца следующего дня минус такое же перед началом. Чего-то не хватает — «нет данных», не часть.
 */
function fromPosts(ctx: Ctx, pubs: PubRow[], x: Period): Record<(typeof METRICS)[number], Num> {
  const none = { views: null, reach: null, engagement: null };
  const at = ctx.db.prepare(
    "SELECT views, reach, engagement, source_updated_at AS at FROM stat_posts WHERE publication_id = ? AND source_updated_at < ? ORDER BY source_updated_at DESC, taken_on DESC LIMIT 1",
  );
  // Снимали, но Buffer ещё ничего не отдавал — значит, счёт начинается с нуля.
  const seen = ctx.db.prepare("SELECT 1 FROM stat_posts WHERE publication_id = ? AND taken_on <= ? AND source_updated_at IS NULL LIMIT 1");
  const out: Record<string, Num[]> = { views: [], reach: [], engagement: [] };
  let fresh = false;
  for (const r of pubs) {
    if (r.published_at >= startOf(addDays(x.to, 1))) continue;
    const end = at.get(r.id, startOf(addDays(x.to, 2))) as (Snap & { at: string }) | undefined;
    if (!end) continue;
    const start = at.get(r.id, startOf(addDays(x.from, 1))) as (Snap & { at: string }) | undefined;
    // Вышла раньше периода, а с чего начинала — неизвестно: сервис тогда ещё не снимал.
    if (!start && publishedDay(r) < x.from && !seen.get(r.id, addDays(x.from, 1))) return none;
    if (end.at !== start?.at) fresh = true;
    for (const m of METRICS) out[m]!.push(end[m] === null ? null : end[m]! - (start?.[m] ?? 0));
  }
  return fresh ? { views: sumKnown(out.views!), reach: sumKnown(out.reach!), engagement: sumKnown(out.engagement!) } : none;
}

function weighted(list: { v: Num; w: Num }[]): Num {
  const known = list.filter((x) => x.v !== null && x.w) as { v: number; w: number }[];
  const w = known.reduce((a, x) => a + x.w, 0);
  return w ? known.reduce((a, x) => a + x.v * x.w, 0) / w : null;
}

/** Последний снимок Публикации не позже дня. */
const lastSnap = (ctx: Ctx, id: number, day: string) =>
  ctx.db.prepare("SELECT views, reach, engagement, avg_watch_sec FROM stat_posts WHERE publication_id = ? AND taken_on <= ? AND views IS NOT NULL ORDER BY taken_on DESC LIMIT 1").get(id, day) as Snap | undefined;

function platformRow(ctx: Ctx, p: Platform, x: Period, prev: Period, issuedOn: string, today: string): PlatformRow {
  const pubs = publications(ctx, p, startOf(addDays(x.to, 1)));
  const within = (q: Period) => pubs.filter((r) => publishedDay(r) >= q.from && publishedDay(r) <= q.to);
  const rowsOf = (q: Period) => {
    const rows = new Map((ctx.db.prepare("SELECT day, gained, lost, views, reach, engagement, avg_watch_sec FROM stat_days WHERE platform = ? AND day BETWEEN ? AND ?").all(p, q.from, q.to) as DayRow[]).map((r) => [r.day, r]));
    return dayRange(q.from, q.to).map((d) => rows.get(d) ?? null);
  };
  const [cur, old] = [rowsOf(x), rowsOf(prev)];
  const by = (f: (r: DayRow) => Num) => compareDays(cur.map((r) => (r ? f(r) : null)), old.map((r) => (r ? f(r) : null)));
  const connected = getConnection(ctx, p)?.status === "connected";
  const waiting = connected && today <= addDays(x.to, RECOUNT_DAYS);
  const netOnly = NET_ONLY.includes(p);
  // «Средний досмотр» аккаунта по дням даёт только YouTube; у остальных — по Публикациям, вышедшим за период.
  const watch = (rows: (DayRow | null)[], q: Period) => {
    const days = rows.filter((r) => r && r.avg_watch_sec !== null) as DayRow[];
    if (p === "youtube") return weighted(days.map((r) => ({ v: r.avg_watch_sec, w: r.views })));
    return weighted(within(q).map((r) => lastSnap(ctx, r.id, today)).map((s) => ({ v: s?.avg_watch_sec ?? null, w: s?.views ?? null })));
  };
  const base = {
    platform: p,
    followers: followersOn(ctx, p, issuedOn, 2),
    netOnly,
    avgWatchSec: cell(watch(cur, x), watch(old, prev)),
    posts: cell(within(x).length, within(prev).length),
  };
  const net = netOnly ? cell(netBySnapshots(ctx, p, x), netBySnapshots(ctx, p, prev)) : by((r) => (r.gained === null || r.lost === null ? null : r.gained - r.lost));
  if (FROM_POSTS.includes(p)) {
    const [a, b] = [fromPosts(ctx, pubs, x), fromPosts(ctx, pubs, prev)];
    // Ждём обновления Buffer, снятого после конца периода; без недавних Публикаций ждать нечего.
    const alive = pubs.some((r) => publishedDay(r) >= addDays(today, -30));
    const came = !!ctx.db.prepare("SELECT 1 FROM stat_posts WHERE platform = ? AND source_updated_at >= ? LIMIT 1").get(p, startOf(addDays(x.to, 1)));
    // Конец периода ещё не пришёл: часть недели с целой прошлой не сравниваем (тикет 38).
    const vs = (m: (typeof METRICS)[number]) => cell(a[m], came ? b[m] : null);
    return {
      ...base, gained: { ...NO_CELL }, lost: { ...NO_CELL }, net,
      views: vs("views"), reach: vs("reach"), engagement: vs("engagement"),
      pending: waiting && alive && !came,
    };
  }
  const last = (ctx.db.prepare("SELECT MAX(day) AS d FROM stat_days WHERE platform = ?").get(p) as { d: string | null }).d;
  // Подписки Instagram за последние сутки приходят на ночь позже остальных цифр.
  const late = last === null || last < x.to || (p === "instagram" && !!cur.at(-1) && cur.at(-1)!.gained === null);
  return {
    ...base, gained: by((r) => r.gained), lost: by((r) => r.lost), net,
    views: by((r) => r.views), reach: by((r) => r.reach), engagement: by((r) => r.engagement),
    pending: waiting && p !== "telegram" && late,
  };
}

// ---------- Публикации периода и «Залетело»

/** Снимок на 2-е сутки (не сняли или Площадка промолчала — на 3-и). */
function daySnap(ctx: Ctx, r: PubRow): Snap | undefined {
  const day = publishedDay(r);
  return ctx.db
    .prepare("SELECT views, reach, engagement, avg_watch_sec FROM stat_posts WHERE publication_id = ? AND taken_on BETWEEN ? AND ? AND views IS NOT NULL ORDER BY taken_on LIMIT 1")
    .get(r.id, addDays(day, VIRAL_AGE_DAYS), addDays(day, VIRAL_AGE_LAST)) as Snap | undefined;
}

/** Последние 20 Публикаций Площадки, вышедшие раньше этой, — снимки того же возраста. */
function earlierSnaps(ctx: Ctx, r: PubRow): Snap[] {
  const out: Snap[] = [];
  // Часть без цифр (удалены, Площадка молчит), поэтому смотрим с запасом.
  for (const e of publications(ctx, r.platform, r.published_at, MEDIAN_POSTS * 3)) {
    const s = daySnap(ctx, e);
    if (s) out.push(s);
    if (out.length === MEDIAN_POSTS) break;
  }
  return out;
}

function reportPost(ctx: Ctx, r: PubRow, factor: number, today: string): ReportPost {
  const viewsDay2 = daySnap(ctx, r)?.views ?? null;
  const earlier = earlierSnaps(ctx, r).map((s) => s.views!);
  const m = earlier.length >= MEDIAN_MIN ? median(earlier) : null;
  const ratio = m && viewsDay2 !== null ? viewsDay2 / m : null;
  return {
    publicationId: r.id, videoId: r.video_id, title: r.title, platform: r.platform, publishedAt: r.published_at, url: r.url,
    views: lastSnap(ctx, r.id, today)?.views ?? null,
    viewsDay2, median: m, sample: earlier.length, ratio,
    viral: ratio !== null && ratio >= factor,
    pending: viewsDay2 === null && today <= addDays(publishedDay(r), VIRAL_AGE_LAST),
  };
}

// ---------- Отчёт целиком

/** Собрать Отчёт за любой период из того, что есть в базе. Ничего не пишет и не отправляет. */
export function buildReport(ctx: Ctx, kind: ReportKind, period: Period, o: { issuedOn?: string; factor?: number } = {}): ReportData {
  const today = localDay(ctx.now());
  const issuedOn = o.issuedOn ?? today;
  const factor = o.factor ?? getSection(ctx, "report").viralFactor;
  const prev = previousPeriod(kind, period);
  const rows = PLATFORMS.map((p) => platformRow(ctx, p, period, prev, issuedOn, today)).filter(
    (r) => getConnection(ctx, r.platform)?.status === "connected" || r.followers !== null || r.views.v !== null || r.posts.v,
  );
  const posts = rows.flatMap((r) =>
    publications(ctx, r.platform, startOf(addDays(period.to, 1))).filter((x) => publishedDay(x) >= period.from).map((x) => reportPost(ctx, x, factor, today)),
  );
  const sum = (k: keyof Metrics) => totalCell(rows.map((r) => r[k]));
  return {
    kind, ...period, prev, issuedOn, factor, rows, posts,
    total: {
      followers: sumKnown(rows.map((r) => r.followers)),
      gained: sum("gained"), lost: sum("lost"), net: sum("net"), views: sum("views"), reach: sum("reach"), engagement: sum("engagement"),
      avgWatchSec: { ...NO_CELL }, posts: sum("posts"),
    },
    focus: pickFocus(posts),
    pending: rows.some((r) => r.pending) || posts.some((p) => p.pending),
  };
}

// ---------- разбор ИИ

type ReviewRow = { publication_id: number; reasons: string | null; advice: string | null; attempts: number; error: string | null };
const reviewRow = (ctx: Ctx, id: number) => ctx.db.prepare("SELECT * FROM post_reviews WHERE publication_id = ?").get(id) as ReviewRow | undefined;

export function reviewsFor(ctx: Ctx, ids: number[]): Map<number, Review> {
  const out = new Map<number, Review>();
  for (const id of ids) {
    const r = reviewRow(ctx, id);
    if (r?.reasons) out.set(id, { reasons: JSON.parse(r.reasons) as string[], advice: r.advice ?? "" });
  }
  return out;
}

/** Кому из разбираемых разбор ещё нужен (не написан, и попытки не кончились). */
const reviewsDue = (ctx: Ctx, d: ReportData) =>
  d.focus.ids.filter((id) => {
    const r = reviewRow(ctx, id);
    return !r?.reasons && (r?.attempts ?? 0) < REVIEW_ATTEMPTS;
  });

async function writeReviews(ctx: Ctx, d: ReportData): Promise<void> {
  for (const id of reviewsDue(ctx, d).slice(0, REVIEWS_PER_RUN)) {
    const post = d.posts.find((p) => p.publicationId === id)!;
    const pub: PubRow = { id, video_id: post.videoId, platform: post.platform, published_at: post.publishedAt, url: post.url, title: post.title };
    const v = ctx.db.prepare("SELECT comment, transcript FROM videos WHERE id = ?").get(post.videoId) as { comment: string; transcript: string | null };
    const t = ctx.db.prepare("SELECT title, body FROM video_texts WHERE video_id = ? AND platform = ?").get(post.videoId, post.platform) as { title: string; body: string } | undefined;
    const f = ctx.db.prepare("SELECT duration_sec FROM video_files WHERE video_id = ? ORDER BY version DESC LIMIT 1").get(post.videoId) as { duration_sec: Num } | undefined;
    const earlier = earlierSnaps(ctx, pub);
    const usual = (k: keyof Snap) => median(earlier.map((s) => s[k]).filter((x): x is number => x !== null));
    const s = daySnap(ctx, pub)!;
    // Попытка считается до запроса: оборвётся служба — платить бесконечно не будем.
    ctx.db.prepare("INSERT INTO post_reviews (publication_id, attempts, updated_at) VALUES (?, 1, ?) ON CONFLICT (publication_id) DO UPDATE SET attempts = attempts + 1, updated_at = excluded.updated_at").run(id, iso(ctx.now()));
    try {
      ctx.secrets.reload();
      const { review, model } = await reviewPost(ctx, {
        platform: post.platform, title: post.title, text: [t?.title, t?.body].filter(Boolean).join("\n"), comment: v.comment, transcript: v.transcript ?? "",
        publishedAt: new Date(post.publishedAt), durationSec: f?.duration_sec ?? null, viral: post.viral, ratio: post.ratio, sample: post.sample,
        numbers: { views: s.views, reach: s.reach, engagement: s.engagement, avgWatchSec: s.avg_watch_sec },
        usual: { views: usual("views"), reach: usual("reach"), engagement: usual("engagement"), avgWatchSec: usual("avg_watch_sec") },
      });
      ctx.db.prepare("UPDATE post_reviews SET reasons = ?, advice = ?, model = ?, error = NULL, updated_at = ? WHERE publication_id = ?").run(JSON.stringify(review.reasons), review.advice, model, iso(ctx.now()), id);
    } catch (e) {
      const error = e instanceof TextsError ? e.message : `сбой: ${(e as Error).message}`;
      ctx.log(`Разбор Публикации №${id}: ${error}`);
      ctx.db.prepare("UPDATE post_reviews SET error = ?, updated_at = ? WHERE publication_id = ?").run(error.slice(0, 300), iso(ctx.now()), id);
    }
  }
}

// ---------- выпуск и досчёт (работник, раз в минуту)

type ReportRow = { id: number; kind: ReportKind; period_from: string; period_to: string; issued_at: string; complete: number; data: string; updated_at: string };

/** Ночной сбор за сегодня закончен у всех подключённых Площадок (снято или попытки кончились). */
function statsDone(ctx: Ctx, today: string): boolean {
  return PLATFORMS.filter((p) => getConnection(ctx, p)?.status === "connected").every((p) => {
    const r = ctx.db.prepare("SELECT status, attempts FROM stat_runs WHERE platform = ? AND taken_on = ?").get(p, today) as { status: string; attempts: number } | undefined;
    return !!r && (r.status === "ok" || (r.status !== "running" && r.attempts >= MAX_ATTEMPTS));
  });
}

const isComplete = (ctx: Ctx, d: ReportData) => (d.pending || reviewsDue(ctx, d).length ? 0 : 1);

function together<R>(ctx: Ctx, fn: () => R): R {
  ctx.db.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    ctx.db.exec("COMMIT");
    return r;
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
}

async function issue(ctx: Ctx, kind: ReportKind, period: Period): Promise<string | null> {
  const d = buildReport(ctx, kind, period);
  // Ни одной Площадки с цифрами (сбор выключен, ничего не подключено) — выпускать нечего.
  if (!d.rows.some((r) => r.followers !== null || r.views.v !== null)) return null;
  await writeReviews(ctx, d);
  const now = iso(ctx.now());
  // Выпуск и Сценарии по нашим хитам (тикет 47) — вместе: выпуск второй раз не выйдет, и хит бы потерялся.
  const fresh = together(ctx, () => {
    const ins = ctx.db
      .prepare("INSERT OR IGNORE INTO reports (kind, period_from, period_to, issued_at, complete, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(kind, d.from, d.to, now, isComplete(ctx, d), JSON.stringify(d), now);
    if (ins.changes) noteHits(ctx, d);
    return !!ins.changes;
  });
  if (!fresh) return null;
  const title = reportTitle(d);
  const body = reportSummary(d, reviewsFor(ctx, d.focus.ids), hitLines(ctx, d));
  const button = { text: "Открыть в панели", url: `${ctx.config.publicUrl}${reportPath(kind, d.from)}` };
  await deliver(ctx, activePeople(ctx).filter((p) => p.role === "admin"), { kind: "report_ready", title, body, ref: `${kind}:${d.from}` },
    (who) => ctx.telegram.sendMessage(who.telegram_id!, `📊 ${title}\n\n${body}`, { button }));
  return `вышел ${title}`;
}

/** Опоздавшие цифры: пересчитать неполные выпуски, если после их прошлого пересчёта прошёл сбор. Без Уведомлений. */
async function recount(ctx: Ctx): Promise<string[]> {
  const run = (ctx.db.prepare("SELECT MAX(finished_at) AS at FROM stat_runs").get() as { at: string | null }).at;
  if (!run) return [];
  const out: string[] = [];
  for (const r of ctx.db.prepare("SELECT * FROM reports WHERE complete = 0 AND updated_at < ? ORDER BY id").all(run) as ReportRow[]) {
    const was = JSON.parse(r.data) as ReportData;
    const d = buildReport(ctx, r.kind, { from: r.period_from, to: r.period_to }, { issuedOn: was.issuedOn, factor: was.factor });
    await writeReviews(ctx, d);
    const complete = isComplete(ctx, d);
    together(ctx, () => {
      ctx.db.prepare("UPDATE reports SET data = ?, complete = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(d), complete, iso(ctx.now()), r.id);
      noteHits(ctx, d);
    });
    out.push(`пересчитан ${reportTitle(d)}${complete ? "" : ", ещё неполный"}`);
  }
  return out;
}

export async function reportsTick(ctx: Ctx): Promise<string[]> {
  const out: string[] = [];
  const s = getSection(ctx, "report");
  const done = !s.collect || statsDone(ctx, localDay(ctx.now()));
  for (const kind of REPORT_KINDS) {
    const due = dueReport(kind, s, ctx.now());
    if (!due || (!done && due.minutesLate < WAIT_STATS_MIN)) continue;
    if (ctx.db.prepare("SELECT 1 FROM reports WHERE kind = ? AND period_from = ?").get(kind, due.period.from)) continue;
    const line = await issue(ctx, kind, due.period);
    if (line) out.push(line);
  }
  if (done) out.push(...(await recount(ctx)));
  return out;
}

// ---------- панель (тикет 38): только чтение, ИИ и Площадки не вызываются

/** Накопленные цифры Публикации по последнему снимку. */
export type PostNumbers = { views: Num; reach: Num; engagement: Num; avgWatchSec: Num; avgWatchPct: Num; takenOn: string };

function postNumbers(ctx: Ctx, id: number): PostNumbers | null {
  return (ctx.db
    .prepare(
      `SELECT views, reach, engagement, avg_watch_sec AS avgWatchSec, avg_watch_pct AS avgWatchPct, taken_on AS takenOn FROM stat_posts
       WHERE publication_id = ? AND COALESCE(views, reach, engagement) IS NOT NULL ORDER BY taken_on DESC LIMIT 1`,
    )
    .get(id) as PostNumbers | undefined) ?? null;
}

/** Точка графика. missing — Площадки, которые в этом ряду цифры отдают, а за этот день (ещё) нет. */
export type DayPoint = { day: string; net: Num; views: Num; missing: Platform[] };
/** Один день на графике не показать — для дневного берём две недели, которые им кончаются. */
const DAILY_CHART_DAYS = 14;

function daySeries(ctx: Ctx, x: Period, platforms: Platform[], today: string): DayPoint[] {
  const days = dayRange(x.from, x.to);
  const lines = platforms.map((p) => {
    const rows = new Map((ctx.db.prepare("SELECT day, gained, lost, views FROM stat_days WHERE platform = ? AND day BETWEEN ? AND ?").all(p, x.from, x.to) as DayRow[]).map((r) => [r.day, r]));
    const pubs = FROM_POSTS.includes(p) ? publications(ctx, p, startOf(addDays(x.to, 1))) : [];
    return {
      p,
      points: days.map((day) => {
        if (day >= today) return { net: null, views: null };
        const [r, one] = [rows.get(day), { from: day, to: day }];
        return {
          net: NET_ONLY.includes(p) ? netBySnapshots(ctx, p, one) : r && r.gained !== null && r.lost !== null ? r.gained - r.lost : null,
          views: FROM_POSTS.includes(p) ? fromPosts(ctx, pubs, one).views : (r?.views ?? null),
        };
      }),
    };
  });
  const gap = (l: (typeof lines)[number], i: number) => (["net", "views"] as const).some((k) => l.points[i]![k] === null && l.points.some((c) => c[k] !== null));
  return days.map((day, i) => ({
    day,
    net: sumKnown(lines.map((l) => l.points[i]!.net)),
    views: sumKnown(lines.map((l) => l.points[i]!.views)),
    missing: day >= today ? [] : lines.filter((l) => gap(l, i)).map((l) => l.p),
  }));
}

/** С какого дня в базе есть хоть какие-то цифры. */
const statsSince = (ctx: Ctx) =>
  (ctx.db.prepare("SELECT MIN(d) AS d FROM (SELECT MIN(day) AS d FROM stat_days UNION ALL SELECT MIN(taken_on) FROM stat_followers)").get() as { d: string | null }).d;

const issuedRow = (ctx: Ctx, kind: ReportKind, from: string) => ctx.db.prepare("SELECT * FROM reports WHERE kind = ? AND period_from = ?").get(kind, from) as ReportRow | undefined;

/** Что открыть без даты: последний выпуск, а если его нет — период, который вышел бы сегодня. */
function defaultPeriod(ctx: Ctx, kind: ReportKind, today: string): Period {
  const due = periodFor(kind, today);
  const before = previousPeriod(kind, due);
  return !issuedRow(ctx, kind, due.from) && issuedRow(ctx, kind, before.from) ? before : due;
}

/** ready — в reviews; waiting — напишем ночью; failed — попытки кончились; none — период не выпускался, ИИ не звали. */
export type ReviewState = "ready" | "waiting" | "failed" | "none";
export type ReportView = Omit<ReportData, "posts"> & {
  today: string;
  /** Период ещё не кончился. */
  running: boolean;
  issuedAt: string | null;
  posts: (ReportPost & { numbers: PostNumbers | null; thumb: Thumb | null })[];
  reviews: Record<number, Review>;
  reviewState: Record<number, ReviewState>;
  series: DayPoint[];
  since: string | null;
  nav: { prev: string | null; next: string | null };
};

/**
 * Отчёт для раздела «Отчёты». Выпущенный период показывается таким, каким вышел (и досчитан ночью), чтобы цифры
 * совпадали со сводкой в Telegram; остальные считаются на лету. Ничего не пишет, ИИ не вызывает.
 */
export function reportView(ctx: Ctx, kindIn: unknown, fromIn?: unknown): ReportView {
  const kind = REPORT_KINDS.find((k) => k === kindIn);
  if (!kind) throw new UserError("Такого вида Отчёта нет");
  if (fromIn !== undefined && !isDay(fromIn)) throw new UserError("Дата указана неверно");
  const today = localDay(ctx.now());
  const period = isDay(fromIn) ? periodOf(kind, fromIn) : defaultPeriod(ctx, kind, today);
  if (period.from > today) throw new UserError("Этот период ещё не начался");
  const row = issuedRow(ctx, kind, period.from);
  const d = row ? (JSON.parse(row.data) as ReportData) : buildReport(ctx, kind, period);
  const reviews = reviewsFor(ctx, d.focus.ids);
  const due = new Set(row && !row.complete ? reviewsDue(ctx, d) : []);
  const state = (id: number): ReviewState => (reviews.has(id) ? "ready" : due.has(id) ? "waiting" : (reviewRow(ctx, id)?.attempts ?? 0) >= REVIEW_ATTEMPTS ? "failed" : "none");
  const thumbs = thumbsOf(ctx, [...new Set(d.posts.map((p) => p.videoId))]);
  const chart = kind === "daily" ? { from: addDays(d.to, 1 - DAILY_CHART_DAYS), to: d.to } : { from: d.from, to: d.to };
  const since = statsSince(ctx);
  const next = addDays(d.to, 1);
  return {
    ...d,
    today,
    running: d.to >= today,
    issuedAt: row?.issued_at ?? null,
    posts: d.posts.map((p) => ({ ...p, numbers: postNumbers(ctx, p.publicationId), thumb: thumbs.get(p.videoId) ?? null })),
    reviews: Object.fromEntries(reviews),
    reviewState: Object.fromEntries(d.focus.ids.map((id) => [id, state(id)])),
    series: daySeries(ctx, chart, d.rows.map((r) => r.platform), today),
    since,
    nav: { prev: since && d.from > since ? previousPeriod(kind, d).from : null, next: next <= today ? next : null },
  };
}

export type ArchiveItem = { id: number; kind: ReportKind; from: string; to: string; issuedAt: string; pending: boolean };
const ARCHIVE_PAGE = 20;

/** Архив выпусков: свежие сверху, страницами (before — id последнего показанного). */
export function reportArchive(ctx: Ctx, kindIn?: unknown, before?: number): { items: ArchiveItem[]; more: boolean } {
  const kind = REPORT_KINDS.find((k) => k === kindIn) ?? null;
  const rows = ctx.db
    .prepare("SELECT id, kind, period_from, period_to, issued_at, json_extract(data, '$.pending') AS pending FROM reports WHERE (? IS NULL OR kind = ?) AND id < ? ORDER BY id DESC LIMIT ?")
    .all(kind, kind, before ?? Number.MAX_SAFE_INTEGER, ARCHIVE_PAGE + 1) as (ReportRow & { pending: number })[];
  return {
    items: rows.slice(0, ARCHIVE_PAGE).map((r) => ({ id: r.id, kind: r.kind, from: r.period_from, to: r.period_to, issuedAt: r.issued_at, pending: !!r.pending })),
    more: rows.length > ARCHIVE_PAGE,
  };
}

/** Цифры вышедшей Публикации для карточки Видео; hit — «🚀 Залетело» по порогу из Настроек. */
export type VideoStats = PostNumbers & { hit: { ratio: number; review: Review | null } | null };

export function videoStats(ctx: Ctx, videoId: number): Partial<Record<Platform, VideoStats>> {
  const today = localDay(ctx.now());
  const factor = getSection(ctx, "report").viralFactor;
  const rows = ctx.db
    .prepare("SELECT p.id, p.video_id, p.platform, p.published_at, p.url, v.title FROM publications p JOIN videos v ON v.id = p.video_id WHERE p.video_id = ? AND p.status = 'published' AND p.published_at IS NOT NULL")
    .all(videoId) as PubRow[];
  const out: Partial<Record<Platform, VideoStats>> = {};
  for (const r of rows) {
    const n = postNumbers(ctx, r.id);
    if (!n) continue;
    const p = reportPost(ctx, r, factor, today);
    out[r.platform] = { ...n, hit: p.viral ? { ratio: p.ratio!, review: reviewsFor(ctx, [r.id]).get(r.id) ?? null } : null };
  }
  return out;
}
