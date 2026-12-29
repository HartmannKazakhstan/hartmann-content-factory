// Подборка идей: сбор и отбор (тикеты 19, 40, 45). Выпуск ставится в очередь, собирает его работник:
// TikTok, Instagram и YouTube → отбор → текст роликов → запись одним разом.
// Выходит по расписанию или кнопкой «Собрать сейчас»; разбор ИИ, Сценарии и сводка — services/digest-scenarios.ts (тикет 41).
import {
  SOURCE_NAMES,
  digestCost,
  digestNotes,
  isHit,
  missed,
  pickQueries,
  queriesFor,
  type FoundVideo,
  type Query,
  type SourceReport,
} from "../domain/digest.ts";
import { DIGEST_CLAUDE_USD, DIGEST_GAP_MS, nextDigestAt } from "../domain/digest-ideas.ts";
import { TOPIC_CHECK_USD, type DroppedVideo } from "../domain/digest-topic.ts";
import { atLocal, localDay } from "../domain/notes.ts";
import type { IdeasSettings } from "../domain/settings.ts";
import { failure } from "../platforms/adapter.ts";
import { apifyCredit, runsCost, scrape, searchYoutube, type ScrapeResult } from "../platforms/scrapers.ts";
import { audit } from "./audit.ts";
import { iso, type Ctx } from "./context.ts";
import { digestIdeas, enqueueIssue, periodOf } from "./digest-scenarios.ts";
import { hasCover, putCover, removeLeftovers } from "./digest-text.ts";
import { pickVideos } from "./digest-topic.ts";
import { UserError, actorOf, notifyAdmins, type PersonRow } from "./people.ts";
import { getSection } from "./settings.ts";

type DigestRow = {
  id: number;
  status: "queued" | "running" | "collected" | "failed";
  requested_by: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  sources: string;
  topics: string;
  apify_usd: number | null;
  credit_used_usd: number | null;
  credit_max_usd: number | null;
  error: string | null;
  dropped: string;
  topic_error: string | null;
};

/** Поставить выпуск в очередь. Пока один собирается, второй не ставится: каждый стоит кредита Apify. */
export function enqueueDigest(ctx: Ctx, by: PersonRow | null, ip = ""): number {
  if (ctx.db.prepare("SELECT 1 FROM digests WHERE status IN ('queued', 'running')").get()) throw new UserError("Подборка уже собирается — подождите несколько минут");
  if (by && manualToday(ctx)) throw new UserError("«Собрать сейчас» работает раз в сутки, сегодня уже собирали. Следующий раз завтра");
  if (!getSection(ctx, "ideas").topics.some((t) => t.enabled)) throw new UserError("Нет ни одной включённой Темы");
  const id = Number(ctx.db.prepare("INSERT INTO digests (requested_by, created_at) VALUES (?, ?)").run(by?.id ?? null, iso(ctx.now())).lastInsertRowid);
  if (by) audit(ctx, actorOf(by, ip), "ideas", `Подборка идей: «Собрать сейчас», выпуск №${id}`);
  return id;
}

/** Сегодня (по Астане) уже собирали кнопкой. Несобранный выпуск не считается: можно попробовать ещё раз. */
const manualToday = (ctx: Ctx) =>
  !!ctx.db.prepare("SELECT 1 FROM digests WHERE requested_by IS NOT NULL AND status <> 'failed' AND created_at >= ?").get(iso(atLocal(localDay(ctx.now()), 0)));

/** Когда следующий выпуск по расписанию. «Собрать сейчас» — внеочередной, очередь не сдвигает. */
function nextDigest(ctx: Ctx): Date | null {
  const last = (where: string) => (ctx.db.prepare(`SELECT MAX(created_at) AS at FROM digests WHERE requested_by IS NULL ${where}`).get() as { at: string | null }).at;
  const day = (at: string | null) => (at ? localDay(new Date(at)) : null);
  const { applied_at } = ctx.db.prepare("SELECT applied_at FROM schema_migrations WHERE id = 16").get() as { applied_at: string };
  return nextDigestAt(getSection(ctx, "ideas"), ctx.now(), {
    lastDay: day(last("AND status <> 'failed'")),
    triedToday: day(last("")) === localDay(ctx.now()),
    since: new Date(`${applied_at.replace(" ", "T")}Z`),
  });
}

/** Раз в минуту: пришло время — поставить выпуск в очередь. Идёт или только что закончился другой сбор — подождать. */
export function digestSchedule(ctx: Ctx): number | null {
  const at = nextDigest(ctx);
  if (!at || at > ctx.now() || !getSection(ctx, "ideas").topics.some((t) => t.enabled)) return null;
  const recent = iso(new Date(ctx.now().getTime() - DIGEST_GAP_MS));
  if (ctx.db.prepare("SELECT 1 FROM digests WHERE status IN ('queued', 'running') OR finished_at > ?").get(recent)) return null;
  return enqueueDigest(ctx, null);
}

/**
 * Работник запустился: выпуск, прерванный на середине, заново не собираем — запуски сборщиков уже оплачены.
 * Ролики прерванного выпуска не записаны, значит, и показанными не считаются.
 */
export async function resetStaleDigests(ctx: Ctx): Promise<number> {
  removeLeftovers();
  const rows = ctx.db.prepare("SELECT id FROM digests WHERE status = 'running'").all() as { id: number }[];
  for (const { id } of rows) await fail(ctx, id, "сбор прервал перезапуск сервиса", []);
  return rows.length;
}

async function fail(ctx: Ctx, id: number, error: string, sources: SourceReport[]): Promise<void> {
  ctx.db.prepare("UPDATE digests SET status = 'failed', error = ?, sources = ?, finished_at = ? WHERE id = ?").run(error, JSON.stringify(sources), iso(ctx.now()), id);
  await notifyAdmins(ctx, "ideas_error", "Подборка идей не собрана", error, "⚠️");
}

/** Взять следующий выпуск из очереди и собрать. null — очередь пуста, иначе строка для журнала службы. */
export async function runNextDigest(ctx: Ctx): Promise<string | null> {
  const d = ctx.db.prepare("SELECT id FROM digests WHERE status = 'queued' ORDER BY id LIMIT 1").get() as { id: number } | undefined;
  if (!d) return null;
  ctx.db.prepare("UPDATE digests SET status = 'running', started_at = ? WHERE id = ?").run(iso(ctx.now()), d.id);
  try {
    return `выпуск №${d.id}: ${await collect(ctx, d.id)}`;
  } catch (e) {
    const { error } = failure(e);
    ctx.log(`подборка №${d.id}: ${error}`);
    await fail(ctx, d.id, error, []);
    return `выпуск №${d.id} не собран — ${error}`;
  }
}

/** Как собралась Площадка: ни одного удачного запуска — не собрана, часть — собрана не полностью. */
function report(source: SourceReport["source"], queries: Query[], r: ScrapeResult, s: IdeasSettings, now: Date): SourceReport {
  return {
    source, queries: queries.length, received: r.received, hits: r.videos.filter((v) => isHit(v, s, now)).length, usd: null,
    status: !r.good ? "failed" : r.errors.length ? "partial" : "ok",
    error: r.errors.length ? [...new Set(r.errors)].join("; ").slice(0, 400) : null,
  };
}

/** YouTube: английские слова, а также фразы и хештеги без кириллицы ищем по всему миру, остальное — в Казахстане (тикет 19). */
function withoutRegion(s: IdeasSettings, queries: Query[]): Set<string> {
  const local = new Set(s.topics.flatMap((t) => [t.ru, t.kz]).filter(Boolean));
  return new Set(queries.map((q) => q.text).filter((x) => !local.has(x) && !/\p{Script=Cyrillic}/u.test(x)));
}

async function collect(ctx: Ctx, id: number): Promise<string> {
  ctx.secrets.reload(); // токены могли ввести или продлить в панели
  const s = getSection(ctx, "ideas");
  const now = ctx.now();
  const deps = { fetch: ctx.fetch, secret: (n: string) => ctx.secrets.get(n), now: ctx.now };
  // Каждый собранный выпуск сдвигает круг запросов: все слова и хештеги спрашиваются по очереди.
  const turn = (ctx.db.prepare("SELECT COALESCE(MAX(turn) + 1, 0) AS n FROM digests").get() as { n: number }).n;
  const sources: SourceReport[] = [];
  const runIds = new Map<SourceReport["source"], string[]>();
  const found: FoundVideo[] = [];

  for (const source of ["tiktok", "instagram", "youtube"] as const) {
    if (!s[source]) {
      sources.push({ source, status: "off", queries: 0, received: 0, hits: 0, usd: null, error: null });
      continue;
    }
    const queries = pickQueries(s.topics, queriesFor(s, source), turn, source !== "instagram" || s.instagramTags);
    if (!queries.length) {
      sources.push({ source, status: "failed", queries: 0, received: 0, hits: 0, usd: null, error: "нечего искать: нет фраз, слов и хештегов во включённых Темах" });
      continue;
    }
    const r = source === "youtube" ? await searchYoutube(deps, queries, s, withoutRegion(s, queries)) : await scrape(deps, source, queries, s);
    found.push(...r.videos);
    if (source !== "youtube") runIds.set(source, r.runIds);
    sources.push(report(source, queries, r, s, now));
  }

  const failed = sources.every(missed);
  const { videos: picked, dropped, error: topicError } = await pickVideos(ctx, found, s, shownKeys(ctx));

  // Цена и остаток кредита — справочно: не ответил Apify — выпуск всё равно выходит.
  for (const r of sources) {
    const ids = runIds.get(r.source);
    if (ids?.length) r.usd = await runsCost(deps, ids).catch(() => null);
  }
  const paid = sources.filter((r) => runIds.get(r.source)?.length);
  const usd = paid.some((r) => r.usd === null) ? null : paid.reduce((n, r) => n + r.usd!, 0);
  const credit = runIds.size ? await apifyCredit(deps).catch(() => null) : null;

  const topics = s.topics.filter((t) => t.enabled).map((t) => ({ id: t.id, name: t.name }));
  const names = new Map(topics.map((t) => [t.id, t.name]));
  const notes = digestNotes(sources);
  const error = failed ? "ни один источник не ответил" : null;
  const ids: number[] = [];
  ctx.db.exec("BEGIN");
  try {
    const ins = ctx.db.prepare(
      `INSERT INTO digest_videos (digest_id, position, source, external_id, url, topic_id, topic, query, caption, hashtags, author, views, views_per_day,
         likes, comments, shares, duration_sec, published_at, cover_url, transcript, transcript_from, transcript_note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    picked.forEach(({ video: v, text }, i) =>
      ids.push(Number(ins.run(id, i + 1, v.source, v.externalId, v.url, v.query.topicId, names.get(v.query.topicId) ?? "", v.query.text, v.caption.slice(0, 5000), JSON.stringify(v.hashtags), v.author,
        v.views, v.viewsPerDay, v.likes, v.comments, v.shares, v.durationSec, v.publishedAt, v.coverUrl, text.text, text.from, text.note).lastInsertRowid)));
    ctx.db
      .prepare("UPDATE digests SET status = ?, error = ?, sources = ?, topics = ?, apify_usd = ?, credit_used_usd = ?, credit_max_usd = ?, finished_at = ?, turn = ?, dropped = ?, topic_error = ? WHERE id = ?")
      .run(failed ? "failed" : "collected", error, JSON.stringify(sources), JSON.stringify(topics), usd, credit?.usedUsd ?? null, credit?.maxUsd ?? null, iso(ctx.now()), failed ? null : turn, JSON.stringify(dropped), topicError, id);
    if (!failed) enqueueIssue(ctx, id);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  picked.forEach((x, i) => x.cover && putCover(ctx, ids[i]!, x.cover));
  // Выключенная в Настройках Площадка — не сбой: пометка в выпуске есть, Уведомления нет.
  const broken = sources.filter((r) => r.status === "failed" || r.status === "partial");
  if (broken.length) {
    await notifyAdmins(ctx, "ideas_error", failed ? "Подборка идей не собрана" : "Подборка идей собрана не полностью",
      [...notes.map((n) => n.replace(/^⚠️ /, "")), ...broken.map((r) => `${SOURCE_NAMES[r.source]}: ${r.error}`)].join("\n"), "⚠️");
  }
  return `роликов ${picked.length}, не по теме ${dropped.length}${topicError ? ` (проверка не прошла: ${topicError})` : ""}; ${sources.map((r) => `${SOURCE_NAMES[r.source]} — ${r.status}, получено ${r.received}, прошло порог ${r.hits}${r.error ? ` (${r.error})` : ""}`).join("; ")}`;
}

/** Показанные ролики и отсеянные проверкой темы: второй раз не показываем и за проверку не платим. */
const shownKeys = (ctx: Ctx) =>
  new Set((ctx.db.prepare("SELECT source || ':' || external_id AS k FROM digest_videos UNION SELECT json_extract(j.value, '$.key') FROM digests d, json_each(d.dropped) j").all() as { k: string }[]).map((r) => r.k));

// ---------- для панели: Идеи → Подборки (тикет 42)

type VideoRow = {
  id: number; source: FoundVideo["source"]; url: string; topic_id: string; query: string; caption: string; author: string; views: number; views_per_day: number;
  duration_sec: number; published_at: string; transcript: string | null; transcript_from: string | null; transcript_note: string | null;
  reasons: string | null;
};

/** Выпуск по номеру, без номера — последний собранный: как собрались Площадки, ролики по Темам, идеи. И что со следующим. */
export function digestView(ctx: Ctx, id?: number) {
  const cost = { ...digestCost(getSection(ctx, "ideas")), claudeUsd: DIGEST_CLAUDE_USD, checkUsd: getSection(ctx, "ideas").autoOnly ? TOPIC_CHECK_USD : 0 };
  const last = ctx.db.prepare("SELECT * FROM digests ORDER BY id DESC LIMIT 1").get() as DigestRow | undefined;
  const plan = {
    nextAt: nextDigest(ctx)?.toISOString() ?? null,
    manualUsed: manualToday(ctx),
    /** Новый выпуск собирается или не собрался. */
    pending: last && last.status !== "collected" ? { id: last.id, failed: last.status === "failed", error: last.error, at: last.finished_at ?? last.created_at } : null,
  };
  const d = id === undefined
    ? ((ctx.db.prepare("SELECT * FROM digests WHERE status = 'collected' ORDER BY id DESC LIMIT 1").get() as DigestRow | undefined) ?? last)
    : (ctx.db.prepare("SELECT * FROM digests WHERE id = ?").get(id) as DigestRow | undefined);
  if (!d && id !== undefined) throw new UserError("Выпуск не найден: их храним год", "not_found", 404);
  if (!d) return { cost, ...plan, digest: null };
  const sources = JSON.parse(d.sources) as SourceReport[];
  const videos = ctx.db.prepare("SELECT * FROM digest_videos WHERE digest_id = ? ORDER BY position").all(d.id) as VideoRow[];
  return {
    cost,
    ...plan,
    digest: {
      ideas: digestIdeas(ctx, d.id),
      id: d.id,
      period: periodOf(ctx, d),
      manual: d.requested_by !== null,
      status: d.status,
      createdAt: d.created_at,
      finishedAt: d.finished_at,
      error: d.error,
      apifyUsd: d.apify_usd,
      credit: d.credit_used_usd === null || d.credit_max_usd === null ? null : { usedUsd: d.credit_used_usd, maxUsd: d.credit_max_usd },
      notes: digestNotes(sources),
      topicError: d.topic_error,
      dropped: (JSON.parse(d.dropped) as DroppedVideo[]).map((v) => ({ ...v, source: SOURCE_NAMES[v.source] })),
      sources: sources.map((r) => ({ ...r, name: SOURCE_NAMES[r.source] })),
      topics: (JSON.parse(d.topics) as { id: string; name: string }[]).map((t) => ({
        name: t.name,
        videos: videos.filter((v) => v.topic_id === t.id).map((v) => ({
          id: v.id, source: SOURCE_NAMES[v.source], url: v.url, caption: v.caption, author: v.author, query: v.query, views: v.views, viewsPerDay: v.views_per_day,
          cover: hasCover(ctx, v.id), durationSec: v.duration_sec, publishedAt: v.published_at, transcript: v.transcript, transcriptNote: v.transcript_note,
          reasons: v.reasons ? (JSON.parse(v.reasons) as string[]) : [],
        })),
      })),
    },
  };
}
export type DigestView = ReturnType<typeof digestView>;

/** Архив: собранные выпуски, новые сверху. Живут год, поэтому весь список сразу. */
export function digestArchive(ctx: Ctx) {
  const rows = ctx.db
    .prepare(
      `SELECT id, created_at, requested_by,
         (SELECT COUNT(*) FROM digest_videos v WHERE v.digest_id = d.id) AS videos,
         (SELECT COUNT(*) FROM scenarios s WHERE s.digest_id = d.id) AS ideas
       FROM digests d WHERE status = 'collected' ORDER BY id DESC`,
    )
    .all() as { id: number; created_at: string; requested_by: number | null; videos: number; ideas: number }[];
  return { items: rows.map((r) => ({ id: r.id, period: periodOf(ctx, r), at: r.created_at, manual: r.requested_by !== null, videos: r.videos, ideas: r.ideas })) };
}
export type DigestArchive = ReturnType<typeof digestArchive>;
