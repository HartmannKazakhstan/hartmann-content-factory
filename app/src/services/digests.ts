// Подборка идей: сбор и отбор (тикеты 19, 40, 45). Выпуск ставится в очередь, собирает его работник:
// TikTok, Instagram и YouTube → отбор → текст роликов → запись одним разом.
// Разбор ИИ, Сценарии, расписание и сводка — тикет 41.
import {
  SOURCE_NAMES,
  digestCost,
  digestNotes,
  isHit,
  missed,
  pickQueries,
  selectVideos,
  type FoundVideo,
  type Query,
  type SourceReport,
} from "../domain/digest.ts";
import type { IdeasSettings } from "../domain/settings.ts";
import { failure } from "../platforms/adapter.ts";
import { apifyCredit, runsCost, scrape, searchYoutube, type ScrapeResult } from "../platforms/scrapers.ts";
import { audit } from "./audit.ts";
import { iso, type Ctx } from "./context.ts";
import { removeLeftovers, videoText, type VideoText } from "./digest-text.ts";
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
};

/** Поставить выпуск в очередь. Пока один собирается, второй не ставится: каждый стоит кредита Apify. */
export function enqueueDigest(ctx: Ctx, by: PersonRow | null, ip = ""): number {
  if (ctx.db.prepare("SELECT 1 FROM digests WHERE status IN ('queued', 'running')").get()) throw new UserError("Подборка уже собирается — подождите несколько минут");
  if (!getSection(ctx, "ideas").topics.some((t) => t.enabled)) throw new UserError("Нет ни одной включённой Темы");
  const id = Number(ctx.db.prepare("INSERT INTO digests (requested_by, created_at) VALUES (?, ?)").run(by?.id ?? null, iso(ctx.now())).lastInsertRowid);
  if (by) audit(ctx, actorOf(by, ip), "ideas", `Подборка идей: пробный сбор №${id}`);
  return id;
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
  const turn = (ctx.db.prepare("SELECT COUNT(*) AS n FROM digests WHERE status = 'collected'").get() as { n: number }).n;
  const sources: SourceReport[] = [];
  const runIds = new Map<SourceReport["source"], string[]>();
  const found: FoundVideo[] = [];

  const limits = { tiktok: s.queriesTiktok, instagram: s.queriesInstagram, youtube: s.queriesYoutube };
  for (const source of ["tiktok", "instagram", "youtube"] as const) {
    if (!s[source]) {
      sources.push({ source, status: "off", queries: 0, received: 0, hits: 0, usd: null, error: null });
      continue;
    }
    const queries = pickQueries(s.topics, limits[source], turn, source !== "instagram" || s.instagramTags);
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
  const picked = selectVideos(found, s, shownKeys(ctx), now);
  // Ссылки сборщиков временные: текст забираем сразу.
  const texts: VideoText[] = [];
  for (const v of picked) texts.push(await videoText(ctx, v));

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
  ctx.db.exec("BEGIN");
  try {
    const ins = ctx.db.prepare(
      `INSERT INTO digest_videos (digest_id, position, source, external_id, url, topic_id, topic, query, caption, hashtags, author, views, views_per_day,
         likes, comments, shares, duration_sec, published_at, cover_url, transcript, transcript_from, transcript_note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    picked.forEach((v, i) =>
      ins.run(id, i + 1, v.source, v.externalId, v.url, v.query.topicId, names.get(v.query.topicId) ?? "", v.query.text, v.caption.slice(0, 5000), JSON.stringify(v.hashtags), v.author,
        v.views, v.viewsPerDay, v.likes, v.comments, v.shares, v.durationSec, v.publishedAt, v.coverUrl, texts[i]!.text, texts[i]!.from, texts[i]!.note));
    ctx.db
      .prepare("UPDATE digests SET status = ?, error = ?, sources = ?, topics = ?, apify_usd = ?, credit_used_usd = ?, credit_max_usd = ?, finished_at = ? WHERE id = ?")
      .run(failed ? "failed" : "collected", error, JSON.stringify(sources), JSON.stringify(topics), usd, credit?.usedUsd ?? null, credit?.maxUsd ?? null, iso(ctx.now()), id);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  // Выключенная в Настройках Площадка — не сбой: пометка в выпуске есть, Уведомления нет.
  const broken = sources.filter((r) => r.status === "failed" || r.status === "partial");
  if (broken.length) {
    await notifyAdmins(ctx, "ideas_error", failed ? "Подборка идей не собрана" : "Подборка идей собрана не полностью",
      [...notes.map((n) => n.replace(/^⚠️ /, "")), ...broken.map((r) => `${SOURCE_NAMES[r.source]}: ${r.error}`)].join("\n"), "⚠️");
  }
  return `роликов ${picked.length}; ${sources.map((r) => `${SOURCE_NAMES[r.source]} — ${r.status}, получено ${r.received}, прошло порог ${r.hits}${r.error ? ` (${r.error})` : ""}`).join("; ")}`;
}

const shownKeys = (ctx: Ctx) =>
  new Set((ctx.db.prepare("SELECT source || ':' || external_id AS k FROM digest_videos").all() as { k: string }[]).map((r) => r.k));

// ---------- для панели: пробный сбор в Настройках (раздел «Подборки» — тикет 42)

type VideoRow = {
  id: number; source: FoundVideo["source"]; url: string; topic_id: string; query: string; caption: string; author: string; views: number; views_per_day: number;
  duration_sec: number; published_at: string; transcript: string | null; transcript_from: string | null; transcript_note: string | null;
};

/** Последний выпуск: как собрались Площадки, ролики по Темам. И во что обойдётся следующий. */
export function digestView(ctx: Ctx) {
  const cost = digestCost(getSection(ctx, "ideas"));
  const d = ctx.db.prepare("SELECT * FROM digests ORDER BY id DESC LIMIT 1").get() as DigestRow | undefined;
  if (!d) return { cost, digest: null };
  const sources = JSON.parse(d.sources) as SourceReport[];
  const videos = ctx.db.prepare("SELECT * FROM digest_videos WHERE digest_id = ? ORDER BY position").all(d.id) as VideoRow[];
  return {
    cost,
    digest: {
      id: d.id,
      status: d.status,
      createdAt: d.created_at,
      finishedAt: d.finished_at,
      error: d.error,
      apifyUsd: d.apify_usd,
      credit: d.credit_used_usd === null || d.credit_max_usd === null ? null : { usedUsd: d.credit_used_usd, maxUsd: d.credit_max_usd },
      notes: digestNotes(sources),
      sources: sources.map((r) => ({ ...r, name: SOURCE_NAMES[r.source] })),
      topics: (JSON.parse(d.topics) as { id: string; name: string }[]).map((t) => ({
        name: t.name,
        videos: videos.filter((v) => v.topic_id === t.id).map((v) => ({
          id: v.id, source: SOURCE_NAMES[v.source], url: v.url, caption: v.caption, author: v.author, query: v.query, views: v.views, viewsPerDay: v.views_per_day,
          durationSec: v.duration_sec, publishedAt: v.published_at, transcript: v.transcript, transcriptNote: v.transcript_note,
        })),
      })),
    },
  };
}
export type DigestView = ReturnType<typeof digestView>;
