// Наши хиты (тикет 47): работник пишет Сценарии по очереди hit_jobs; вкладка «Наши хиты» для Админов.
import { HIT_ATTEMPTS, HIT_COUNT, HIT_RETRY_MS, MORE_COUNT, belowLabel, scenariosWord, type HitKind, type HitPost } from "../domain/hits.ts";
import { NoteError, fmtDay, localDay } from "../domain/notes.ts";
import { periodLabel } from "../domain/report.ts";
import { PLATFORM_NAMES } from "../domain/settings.ts";
import { TextsError } from "../domain/texts.ts";
import { PLATFORMS, type Platform } from "../domain/types.ts";
import { writeHitScenarios } from "./ai.ts";
import { audit } from "./audit.ts";
import { iso, type Ctx } from "./context.ts";
import { putScenarios, rejectedIdeas, scenarioItem, type ScenarioRow } from "./notes.ts";
import { UserError, actorOf, type PersonRow } from "./people.ts";
import { reviewsFor, videoStats } from "./reports.ts";
import { getSection } from "./settings.ts";
import { thumbsOf } from "./thumbs.ts";

type HitRow = {
  id: number; kind: HitKind; video_id: number; period_from: string; period_to: string; publication_id: number; platform: Platform;
  views_day2: number | null; ratio: number | null; sample: number; factor: number; viral: number; created_at: string;
};
type JobRow = { id: number; hit_id: number; want: number; requested_by: number | null; attempts: number; run_after: string | null; started_at: string | null; done_at: string | null; error: string | null };

const SERVICE = { id: null, name: "Сервис" };
const hitsOf = (ctx: Ctx, videoId: number) => ctx.db.prepare("SELECT * FROM hits WHERE video_id = ? ORDER BY id DESC").all(videoId) as HitRow[];

/**
 * Где Видео вышло и как сработало: Площадки, которые нашёл Отчёт, и те, где оно залетело позже.
 * Отношение к обычному — из Отчёта, накопленные цифры — свежие.
 */
function hitPosts(ctx: Ctx, videoId: number, hits: HitRow[]): (HitPost & { viral: boolean })[] {
  const stats = videoStats(ctx, videoId);
  const text = ctx.db.prepare("SELECT title, body FROM video_texts WHERE video_id = ? AND platform = ?");
  return PLATFORMS.flatMap((platform) => {
    const h = hits.filter((x) => x.platform === platform).sort((a, b) => b.viral - a.viral)[0];
    const s = stats[platform];
    if (!h && !s?.hit) return [];
    const t = text.get(videoId, platform) as { title: string; body: string } | undefined;
    return [{
      platform,
      text: [t?.title, t?.body].filter(Boolean).join("\n"),
      views: s?.views ?? h?.views_day2 ?? null,
      reach: s?.reach ?? null,
      engagement: s?.engagement ?? null,
      avgWatchSec: s?.avgWatchSec ?? null,
      ratio: h?.ratio ?? s?.hit?.ratio ?? null,
      viral: h?.viral === 1 || !!s?.hit,
      review: s?.hit?.review ?? (h ? (reviewsFor(ctx, [h.publication_id]).get(h.publication_id) ?? null) : null),
    }];
  });
}

// ---------- очередь работника

export function resetStaleHitJobs(ctx: Ctx): number {
  return Number(ctx.db.prepare("UPDATE hit_jobs SET started_at = NULL WHERE done_at IS NULL AND started_at IS NOT NULL").run().changes);
}

/** Взять следующую задачу и выполнить. false — сейчас делать нечего. */
export async function runNextHitJob(ctx: Ctx): Promise<boolean> {
  const job = ctx.db
    .prepare("SELECT * FROM hit_jobs WHERE done_at IS NULL AND started_at IS NULL AND (run_after IS NULL OR run_after <= ?) ORDER BY id LIMIT 1")
    .get(iso(ctx.now())) as JobRow | undefined;
  if (!job) return false;
  // Попытка считается до запроса: оборвётся служба — платить бесконечно не будем.
  const attempt = job.attempts + 1;
  ctx.db.prepare("UPDATE hit_jobs SET started_at = ?, attempts = ? WHERE id = ?").run(iso(ctx.now()), attempt, job.id);
  let error: string | null = null;
  try {
    await runJob(ctx, job);
  } catch (e) {
    error = e instanceof TextsError || e instanceof NoteError || e instanceof UserError ? e.message : `сбой: ${(e as Error).message}`;
  }
  const again = error !== null && job.requested_by === null && attempt < HIT_ATTEMPTS;
  ctx.db
    .prepare("UPDATE hit_jobs SET started_at = CASE WHEN ? THEN NULL ELSE started_at END, done_at = ?, run_after = ?, error = ? WHERE id = ?")
    .run(again ? 1 : 0, again ? null : iso(ctx.now()), again ? iso(new Date(ctx.now().getTime() + HIT_RETRY_MS)) : null, error, job.id);
  if (error) {
    ctx.log(`Сценарии по Нашему хиту №${job.hit_id}: ${error}`);
    if (!again) audit(ctx, SERVICE, "scenarios_error", `Сценарии по Нашему хиту №${job.hit_id} не написаны: ${error}`);
  }
  return true;
}

async function runJob(ctx: Ctx, job: JobRow): Promise<void> {
  const h = ctx.db.prepare("SELECT * FROM hits WHERE id = ?").get(job.hit_id) as HitRow | undefined;
  if (!h) return;
  const v = ctx.db.prepare("SELECT title, comment, transcript FROM videos WHERE id = ?").get(h.video_id) as { title: string; comment: string; transcript: string | null };
  const f = ctx.db.prepare("SELECT duration_sec FROM video_files WHERE video_id = ? ORDER BY version DESC LIMIT 1").get(h.video_id) as { duration_sec: number | null } | undefined;
  const posts = hitPosts(ctx, h.video_id, hitsOf(ctx, h.video_id));
  const existing = ctx.db
    .prepare("SELECT s.title, s.hook FROM scenarios s JOIN hits h ON h.id = s.hit_id WHERE h.video_id = ? AND s.status <> 'rejected' ORDER BY s.id")
    .all(h.video_id) as { title: string; hook: string }[];
  ctx.secrets.reload();
  const { scenarios, model } = await writeHitScenarios(ctx, {
    count: job.want, viral: posts.some((p) => p.viral), title: v.title, comment: v.comment, transcript: v.transcript ?? "", durationSec: f?.duration_sec ?? null,
    posts, existing, rejected: rejectedIdeas(ctx),
  });
  ctx.db.exec("BEGIN");
  try {
    putScenarios(ctx, { hitId: h.id }, scenarios, model);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  audit(ctx, SERVICE, "scenarios_written", `Наш хит, Видео №${h.video_id} «${v.title}»: ${scenarios.length} ${scenariosWord(scenarios.length)} (${model})`);
}

/** «Ещё сценарии» — 3 новых; если ни одного не написано — столько, сколько было положено. Ждущий повтора запускается сразу. */
export function moreHitScenarios(ctx: Ctx, actor: PersonRow, videoId: number, hitId: unknown, ip?: string): void {
  const h = hitsOf(ctx, videoId).find((x) => x.id === hitId);
  if (!h) throw new UserError("Наш хит не найден", "not_found", 404);
  const open = ctx.db.prepare("SELECT * FROM hit_jobs WHERE hit_id = ? AND done_at IS NULL").get(h.id) as JobRow | undefined;
  if (open && !(open.run_after && !open.started_at)) throw new UserError("Сценарии уже пишутся, подожди минуту-две");
  if (open) ctx.db.prepare("UPDATE hit_jobs SET run_after = NULL, error = NULL WHERE id = ?").run(open.id);
  else {
    const any = ctx.db.prepare("SELECT 1 FROM scenarios WHERE hit_id = ? LIMIT 1").get(h.id);
    ctx.db.prepare("INSERT INTO hit_jobs (hit_id, want, requested_by, created_at) VALUES (?, ?, ?, ?)").run(h.id, any ? MORE_COUNT : HIT_COUNT[h.kind], actor.id, iso(ctx.now()));
  }
  audit(ctx, actorOf(actor, ip), "scenarios_more", `Наш хит, Видео №${videoId}: «Ещё сценарии»`);
}

// ---------- для панели (только Админы)

/** Лучшее Видео недели с пометкой, если Видео нигде порог не прошло. */
function weekView(ctx: Ctx, h: HitRow, passed: boolean) {
  return { label: periodLabel("weekly", { from: h.period_from, to: h.period_to }, localDay(ctx.now())), below: passed || h.viral ? null : belowLabel(h) };
}

function card(ctx: Ctx, videoId: number, hits: HitRow[], thumbs: ReturnType<typeof thumbsOf>) {
  const v = ctx.db.prepare("SELECT title FROM videos WHERE id = ?").get(videoId) as { title: string };
  const c = ctx.db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM scenarios s JOIN hits h ON h.id = s.hit_id WHERE h.video_id = ?1 AND s.status <> 'rejected') AS scenarios,
              (SELECT COUNT(*) FROM hit_jobs j JOIN hits h ON h.id = j.hit_id WHERE h.video_id = ?1 AND j.done_at IS NULL AND (j.run_after IS NULL OR j.started_at IS NOT NULL)) AS writing`,
    )
    .get(videoId) as { scenarios: number; writing: number };
  const viral = hits.find((h) => h.kind === "viral");
  return {
    videoId,
    title: v.title,
    thumb: thumbs.get(videoId) ?? null,
    viral: viral ? { platformName: PLATFORM_NAMES[viral.platform], ratio: viral.ratio } : null,
    weeks: hits.filter((h) => h.kind === "weekly").map((h) => weekView(ctx, h, !!viral)),
    foundOn: fmtDay(localDay(new Date(hits[0]!.created_at)), ctx.now()),
    scenarios: c.scenarios,
    writing: c.writing > 0,
  };
}

/** Видео, свежие сверху: одно Видео — одна строка, даже если оно и залетело, и лучшее за неделю. */
export function listHits(ctx: Ctx) {
  const rows = ctx.db.prepare("SELECT * FROM hits ORDER BY id DESC").all() as HitRow[];
  const byVideo = new Map<number, HitRow[]>();
  for (const r of rows) byVideo.set(r.video_id, [...(byVideo.get(r.video_id) ?? []), r]);
  const thumbs = thumbsOf(ctx, [...byVideo.keys()]);
  return { items: [...byVideo].map(([id, hits]) => card(ctx, id, hits, thumbs)) };
}

export function hitView(ctx: Ctx, videoId: number) {
  const hits = hitsOf(ctx, videoId);
  if (!hits.length) throw new UserError("Наш хит не найден", "not_found", 404);
  const viral = hits.some((h) => h.kind === "viral");
  return {
    ...card(ctx, videoId, hits, thumbsOf(ctx, [videoId])),
    model: getSection(ctx, "models").scenarios,
    posts: hitPosts(ctx, videoId, hits).map(({ text: _, ...p }) => ({ ...p, platformName: PLATFORM_NAMES[p.platform] })),
    groups: hits.map((h) => {
      const job = ctx.db.prepare("SELECT * FROM hit_jobs WHERE hit_id = ? ORDER BY id DESC LIMIT 1").get(h.id) as JobRow | undefined;
      const retry = !!job && !job.done_at && !job.started_at && !!job.run_after;
      return {
        hitId: h.id,
        kind: h.kind,
        week: h.kind === "weekly" ? weekView(ctx, h, viral) : null,
        want: job?.want ?? HIT_COUNT[h.kind],
        writing: !!job && !job.done_at && !retry,
        /** Само попробует ещё раз. */
        retry,
        lastError: job?.error ?? null,
        scenarioList: (ctx.db.prepare("SELECT * FROM scenarios WHERE hit_id = ? ORDER BY id").all(h.id) as ScenarioRow[]).map(scenarioItem),
      };
    }),
  };
}
export type HitCard = ReturnType<typeof listHits>["items"][number];
export type HitView = ReturnType<typeof hitView>;
