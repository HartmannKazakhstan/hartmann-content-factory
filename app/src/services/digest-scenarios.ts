// Подборка идей после сбора (тикет 41): очередь digest_jobs — разбор роликов, Сценарии, сводка Админам; «Ещё идеи»; хранение год.
import {
  DIGEST_ATTEMPTS, DIGEST_KEEP_DAYS, DIGEST_RETRY_MS, DIGEST_SCENARIOS,
  digestPeriod, digestSummary, videoTitle, type DigestVideo,
} from "../domain/digest-ideas.ts";
import { digestNotes, type SourceId, type SourceReport } from "../domain/digest.ts";
import { NoteError, localDay } from "../domain/notes.ts";
import { TextsError } from "../domain/texts.ts";
import { reviewDigest, writeDigestScenarios, type AiImage } from "./ai.ts";
import { audit } from "./audit.ts";
import { iso, type Ctx } from "./context.ts";
import { readCover, removeCover, saveCover } from "./digest-text.ts";
import { putScenarios, rejectedIdeas, scenarioItem, type ScenarioRow } from "./notes.ts";
import { UserError, actorOf, notifyAdmins, type PersonRow } from "./people.ts";
import { getSection } from "./settings.ts";

/** issue — выпуск собран: разбор, Сценарии, сводка; more — «Ещё идеи» по выпуску. */
type JobRow = { id: number; digest_id: number; kind: "issue" | "more"; attempts: number; run_after: string | null; started_at: string | null; done_at: string | null; error: string | null };
type VideoRow = {
  id: number; source: SourceId; topic_id: string; topic: string; author: string; caption: string; hashtags: string; views: number; views_per_day: number;
  likes: number | null; comments: number | null; shares: number | null; duration_sec: number; published_at: string; url: string; cover_url: string | null;
  transcript: string | null; reasons: string | null;
};

const SERVICE = { id: null, name: "Сервис" };
const videosOf = (ctx: Ctx, id: number) => ctx.db.prepare("SELECT * FROM digest_videos WHERE digest_id = ? ORDER BY position").all(id) as VideoRow[];
const scenariosOf = (ctx: Ctx, id: number) => ctx.db.prepare("SELECT * FROM scenarios WHERE digest_id = ? ORDER BY id").all(id) as ScenarioRow[];
const lastJob = (ctx: Ctx, id: number) => ctx.db.prepare("SELECT * FROM digest_jobs WHERE digest_id = ? ORDER BY id DESC LIMIT 1").get(id) as JobRow | undefined;

const forAi = (v: VideoRow): DigestVideo => ({
  id: v.id, source: v.source, topic: v.topic, author: v.author, caption: v.caption, hashtags: JSON.parse(v.hashtags), views: v.views, viewsPerDay: v.views_per_day,
  likes: v.likes, comments: v.comments, shares: v.shares, durationSec: v.duration_sec, publishedAt: v.published_at, transcript: v.transcript,
  reasons: v.reasons ? JSON.parse(v.reasons) : null,
});

/** Поставить разбор собранного выпуска. Вызывается в одной транзакции с записью роликов. */
export function enqueueIssue(ctx: Ctx, digestId: number): void {
  ctx.db.prepare("INSERT INTO digest_jobs (digest_id, kind, created_at) VALUES (?, 'issue', ?)").run(digestId, iso(ctx.now()));
}

/** «Ещё идеи» — 3 новых Сценария по роликам выпуска. Ждущий повтора разбор запускается сразу. */
export function moreIdeas(ctx: Ctx, actor: PersonRow, digestId: number, ip?: string): void {
  const d = ctx.db.prepare("SELECT status FROM digests WHERE id = ?").get(digestId) as { status: string } | undefined;
  if (!d) throw new UserError("Выпуск не найден", "not_found", 404);
  if (d.status !== "collected") throw new UserError("Этот выпуск не собран, писать идеи не по чему");
  if (!videosOf(ctx, digestId).length) throw new UserError("В этом выпуске нет роликов, писать идеи не по чему");
  const job = lastJob(ctx, digestId);
  if (job && !job.done_at) {
    if (job.started_at || !job.run_after) throw new UserError("Идеи уже пишутся, подожди несколько минут");
    ctx.db.prepare("UPDATE digest_jobs SET run_after = NULL WHERE id = ?").run(job.id);
  } else ctx.db.prepare("INSERT INTO digest_jobs (digest_id, kind, created_at) VALUES (?, 'more', ?)").run(digestId, iso(ctx.now()));
  audit(ctx, actorOf(actor, ip), "scenarios_more", `Подборка идей, выпуск №${digestId}: «Ещё идеи»`);
}

export function resetStaleDigestJobs(ctx: Ctx): number {
  return Number(ctx.db.prepare("UPDATE digest_jobs SET started_at = NULL WHERE done_at IS NULL AND started_at IS NOT NULL").run().changes);
}

/** Взять следующую задачу и выполнить. false — сейчас делать нечего. */
export async function runNextDigestJob(ctx: Ctx): Promise<boolean> {
  const job = ctx.db
    .prepare("SELECT * FROM digest_jobs WHERE done_at IS NULL AND started_at IS NULL AND (run_after IS NULL OR run_after <= ?) ORDER BY id LIMIT 1")
    .get(iso(ctx.now())) as JobRow | undefined;
  if (!job) return false;
  // Попытка считается до запроса: оборвётся служба — платить бесконечно не будем.
  const attempt = job.attempts + 1;
  ctx.db.prepare("UPDATE digest_jobs SET started_at = ?, attempts = ? WHERE id = ?").run(iso(ctx.now()), attempt, job.id);
  const last = job.kind === "more" || attempt >= DIGEST_ATTEMPTS;
  let error: string | null = null;
  try {
    // Служба обрывалась на каждой попытке: ИИ больше не зовём, только закрываем задачу.
    if (attempt > DIGEST_ATTEMPTS) throw new TextsError("служба перезапускалась во время работы ИИ");
    error = await runJob(ctx, job, attempt, last);
  } catch (e) {
    error = message(e);
  }
  const again = error !== null && !last;
  if (error) {
    ctx.log(`Подборка №${job.digest_id}: ${error}`);
    if (!again) audit(ctx, SERVICE, "scenarios_error", `Подборка идей, выпуск №${job.digest_id}: ИИ не дописал: ${error}`);
  }
  // Сводка — до отметки «готово»: оборвётся служба, задача вернётся и сводка всё равно уйдёт. Второй не будет: summary_at.
  if (job.kind === "issue" && !again) await sendSummary(ctx, job.digest_id, error);
  ctx.db
    .prepare("UPDATE digest_jobs SET started_at = CASE WHEN ? THEN NULL ELSE started_at END, done_at = ?, run_after = ?, error = ? WHERE id = ?")
    .run(again ? 1 : 0, again ? null : iso(ctx.now()), again ? iso(new Date(ctx.now().getTime() + DIGEST_RETRY_MS)) : null, error, job.id);
  return true;
}

const message = (e: unknown) => (e instanceof TextsError || e instanceof NoteError || e instanceof UserError ? e.message : `сбой: ${(e as Error).message}`);

/** Возвращает ошибку разбора, если Сценарии написаны и без него (последняя попытка). */
async function runJob(ctx: Ctx, job: JobRow, attempt: number, last: boolean): Promise<string | null> {
  const found = videosOf(ctx, job.digest_id);
  if (!found.length) return null;
  ctx.secrets.reload();
  if (attempt === 1) await Promise.all(found.map((v) => saveCover(ctx, v.id, v.cover_url)));
  let reviewError: string | null = null;
  try {
    // Обложки — только с первой попытки: битая картинка не должна сорвать и повторы.
    await review(ctx, job.digest_id, attempt === 1);
  } catch (e) {
    if (!last) throw e;
    reviewError = message(e);
  }
  const written = scenariosOf(ctx, job.digest_id);
  // Задача вернулась после обрыва, а Сценарии уже есть — второй раз не платим.
  if (job.kind === "issue" && written.length) return reviewError;
  const videos = videosOf(ctx, job.digest_id);
  const { scenarios, model } = await writeDigestScenarios(ctx, {
    videos: videos.map(forAi),
    existing: written.filter((s) => s.status !== "rejected").map((s) => ({ title: s.title, hook: s.hook })),
    rejected: rejectedIdeas(ctx),
  });
  const refs = videos.map((v) => ({ id: v.id, source: v.source, url: v.url, title: videoTitle(v) }));
  ctx.db.exec("BEGIN");
  try {
    putScenarios(ctx, { digestId: job.digest_id, refs }, scenarios, model);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  audit(ctx, SERVICE, "scenarios_written", `Подборка идей, выпуск №${job.digest_id}: ${scenarios.length} Сценария (${model})`);
  return reviewError;
}

/** Причины «почему выстрелил» — для роликов, у которых их ещё нет: за готовый разбор второй раз не платим. */
async function review(ctx: Ctx, digestId: number, withCovers: boolean): Promise<void> {
  const todo = videosOf(ctx, digestId).filter((v) => !v.reasons);
  if (!todo.length) return;
  const images = (withCovers ? todo : []).flatMap((v, i): AiImage[] => {
    const c = readCover(ctx, v.id);
    return c ? [{ label: `Обложка ролика ${i + 1}:`, mime: c.mime, data: c.bytes.toString("base64") }] : [];
  });
  const { reasons, model } = await reviewDigest(ctx, todo.map(forAi), images);
  const put = ctx.db.prepare("UPDATE digest_videos SET reasons = ?, review_model = ? WHERE id = ?");
  for (const [n, list] of reasons) put.run(JSON.stringify(list), model, todo[n - 1]!.id);
}

/** Дни выпуска: «23-25.12». */
export function periodOf(ctx: Ctx, d: { id: number; created_at: string }): string {
  const prev = ctx.db.prepare("SELECT created_at FROM digests WHERE id < ? AND status = 'collected' ORDER BY id DESC LIMIT 1").get(d.id) as { created_at: string } | undefined;
  const day = (at: string) => localDay(new Date(at));
  return digestPeriod(day(d.created_at), getSection(ctx, "ideas").everyDays, prev ? day(prev.created_at) : null);
}

async function sendSummary(ctx: Ctx, digestId: number, aiError: string | null): Promise<void> {
  const now = iso(ctx.now());
  if (!ctx.db.prepare("UPDATE digests SET summary_at = ? WHERE id = ? AND summary_at IS NULL").run(now, digestId).changes) return;
  const d = ctx.db.prepare("SELECT id, created_at, sources, topics, topic_error, json_array_length(dropped) AS dropped FROM digests WHERE id = ?").get(digestId) as { id: number; created_at: string; sources: string; topics: string; topic_error: string | null; dropped: number };
  const body = digestSummary({
    topics: JSON.parse(d.topics),
    videos: videosOf(ctx, digestId).map((v) => ({ topicId: v.topic_id, source: v.source, views: v.views, viewsPerDay: v.views_per_day, caption: v.caption, author: v.author })),
    scenarios: scenariosOf(ctx, digestId).filter((s) => s.status !== "rejected"),
    notes: digestNotes(JSON.parse(d.sources) as SourceReport[]),
    dropped: d.dropped,
    topicError: d.topic_error,
    aiError,
  });
  await notifyAdmins(ctx, "ideas_ready", `Подборка идей · ${periodOf(ctx, d)}`, body, "💡", { ref: String(digestId) });
}

/** Что ИИ написал по выпуску — для панели. */
export function digestIdeas(ctx: Ctx, digestId: number) {
  const job = lastJob(ctx, digestId);
  const retry = !!job && !job.done_at && !job.started_at && !!job.run_after;
  return {
    want: DIGEST_SCENARIOS,
    writing: !!job && !job.done_at && !retry,
    /** Само попробует ещё раз. */
    retry,
    lastError: job?.error ?? null,
    scenarios: scenariosOf(ctx, digestId).map(scenarioItem),
  };
}

/** Хранение: выпуски старше года удаляются вместе с роликами; идеи «В работе» и «Снято» остаются навсегда. */
export function cleanupDigests(ctx: Ctx): number {
  const edge = iso(new Date(ctx.now().getTime() - DIGEST_KEEP_DAYS * 86_400_000));
  const videos = ctx.db.prepare("SELECT v.id FROM digest_videos v JOIN digests d ON d.id = v.digest_id WHERE d.created_at < ?").all(edge) as { id: number }[];
  ctx.db.exec("BEGIN");
  try {
    ctx.db.prepare("DELETE FROM scenarios WHERE status IN ('new', 'rejected') AND digest_id IN (SELECT id FROM digests WHERE created_at < ?)").run(edge);
    const n = Number(ctx.db.prepare("DELETE FROM digests WHERE created_at < ?").run(edge).changes);
    ctx.db.exec("COMMIT");
    for (const v of videos) removeCover(ctx, v.id);
    return n;
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
}
