// Превью Видео (тикет 44): один кадр JPEG рядом с файлом версии — `v2-abc.mov` → `v2-abc.jpg`.
// Делает работник для всех текущих версий (и старых Видео), а если ещё не успел — панель при первом запросе.
import fs from "node:fs";
import type { Ctx } from "./context.ts";
import type { FileRow } from "./videos.ts";

/** Что нужно панели, чтобы нарисовать превью нужной формы до загрузки картинки. */
export type Thumb = { v: number; w: number | null; h: number | null };

export const thumbPath = (videoPath: string) => videoPath.replace(/\.[^./\\]+$/, "") + ".jpg";

const exists = (p: string) => {
  try {
    return fs.statSync(p).size > 0;
  } catch {
    return false;
  }
};

/** Метка кадра: чуть дальше начала, где у многих роликов чёрный экран или заставка. */
export const frameAt = (durationSec: number | null) => (durationSec && durationSec > 0 ? Math.min(1.5, durationSec * 0.3) : 0);

// Один ffmpeg за раз на службу (VPS — 1 vCPU), одинаковые запросы ждут один и тот же кадр.
const inflight = new Map<string, Promise<string | null>>();
let chain: Promise<unknown> = Promise.resolve();
// Файлы, с которых кадр не снялся: работник не берёт их по кругу (панель при запросе ещё раз попробует).
const failed = new Set<string>();

/** Путь к кадру версии; если кадра нет — снять. null — файла Видео уже нет или ffmpeg не смог. */
export function ensureThumb(ctx: Ctx, f: Pick<FileRow, "path" | "duration_sec">): Promise<string | null> {
  const out = thumbPath(f.path);
  if (exists(out)) return Promise.resolve(out);
  if (!exists(f.path)) return Promise.resolve(null);
  const running = inflight.get(out);
  if (running) return running;
  const job = chain.then(async () => {
    if (exists(out)) return out; // другая служба успела раньше
    // Пишем во временный файл и переименовываем: никто не получит полкартинки.
    const tmp = `${out}.${process.pid}.tmp`;
    try {
      const r = await ctx.extractFrame(f.path, tmp, frameAt(f.duration_sec));
      if (!r.ok) {
        ctx.log(`превью: ${r.reason}`, { file: f.path });
        return null;
      }
      fs.renameSync(tmp, out);
      return out;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });
  const done = job.finally(() => inflight.delete(out));
  inflight.set(out, done);
  chain = done.catch(() => null);
  return done;
}

/** Кадры текущих версий, которых ещё нет (новые загрузки и Видео до тикета 44). Возвращает, сколько сделано. */
export async function makeMissingThumbs(ctx: Ctx, limit = 50): Promise<number> {
  const rows = ctx.db
    .prepare(
      `SELECT f.path, f.duration_sec FROM video_files f
        WHERE f.version = (SELECT MAX(version) FROM video_files g WHERE g.video_id = f.video_id)
        ORDER BY f.video_id DESC`,
    )
    .all() as Pick<FileRow, "path" | "duration_sec">[];
  let made = 0;
  for (const f of rows) {
    if (made >= limit) break;
    if (failed.has(f.path) || exists(thumbPath(f.path)) || !exists(f.path)) continue;
    if (await ensureThumb(ctx, f)) made++;
    else failed.add(f.path);
  }
  return made;
}

/** Текущие версии файлов для карточек: номер версии (для адреса картинки) и размеры для формы превью. */
export function thumbsOf(ctx: Ctx, videoIds: number[]): Map<number, Thumb> {
  const map = new Map<number, Thumb>();
  if (!videoIds.length) return map;
  const rows = ctx.db
    .prepare(
      `SELECT video_id, version, width, height FROM video_files f
        WHERE video_id IN (${videoIds.map(() => "?").join(",")})
          AND version = (SELECT MAX(version) FROM video_files g WHERE g.video_id = f.video_id)`,
    )
    .all(...videoIds) as { video_id: number; version: number; width: number | null; height: number | null }[];
  for (const r of rows) map.set(r.video_id, { v: r.version, w: r.width, h: r.height });
  return map;
}
