// Хранение файлов Видео (тикеты 10, 33): через N дней (Настройки, по умолчанию 30) после «Завершено», «Отклонено»,
// «Отозвано» файлы всех версий удаляются с диска. Запись, тексты, ссылки на Публикации и кадр превью остаются
// (кадр снимается перед удалением, если его ещё нет, — тикет 44: превью показывается и без файла).
import fs from "node:fs";
import path from "node:path";
import { FINAL_VIDEO_STATUSES } from "../domain/video.ts";
import { audit } from "./audit.ts";
import { iso, type Actor, type Ctx } from "./context.ts";
import { getSection } from "./settings.ts";
import { ensureThumb } from "./thumbs.ts";
import type { FileRow } from "./videos.ts";

const SERVICE: Actor = { id: null, name: "Сервис" };
const DAY_MS = 86_400_000;

type Due = FileRow & { title: string };

const mb = (b: number) => `${Math.round(b / 1024 ** 2)} МБ`;

/** Удалить файлы Видео старше срока. Возвращает, сколько файлов и байт освобождено. */
export async function deleteOldVideoFiles(ctx: Ctx): Promise<{ videos: number; files: number; bytes: number }> {
  const days = getSection(ctx, "storage").deleteAfterDays;
  const cutoff = iso(new Date(ctx.now().getTime() - days * DAY_MS));
  const rows = ctx.db
    .prepare(
      `SELECT f.*, v.title FROM video_files f JOIN videos v ON v.id = f.video_id
        WHERE f.deleted_at IS NULL AND v.status IN (${FINAL_VIDEO_STATUSES.map(() => "?").join(",")}) AND v.status_at <= ?
        ORDER BY f.video_id, f.version`,
    )
    .all(...FINAL_VIDEO_STATUSES, cutoff) as Due[];
  const byVideo = new Map<number, Due[]>();
  for (const r of rows) byVideo.set(r.video_id, [...(byVideo.get(r.video_id) ?? []), r]);
  let files = 0;
  let bytes = 0;
  for (const [videoId, list] of byVideo) {
    let freed = 0;
    for (const f of list) {
      // Кадр превью — до удаления файла (у старых версий его могло не быть).
      if (fs.existsSync(f.path)) await ensureThumb(ctx, f);
      let size = 0;
      try {
        size = fs.statSync(f.path).size;
      } catch {
        /* файла уже нет — просто отмечаем */
      }
      fs.rmSync(f.path, { force: true });
      ctx.db.prepare("UPDATE video_files SET deleted_at = ? WHERE id = ?").run(iso(ctx.now()), f.id);
      freed += size;
      files++;
    }
    bytes += freed;
    audit(
      ctx,
      SERVICE,
      "video_files_deleted",
      `Видео №${videoId} «${list[0]!.title}»: файлы удалены по сроку хранения ${days} дн. (${list.length} шт., ${mb(freed)}); запись, тексты и ссылки остались`,
    );
  }
  // Пустые папки Видео не оставляем (кадры превью лежат там же — такие папки не пустые).
  for (const id of byVideo.keys()) {
    const dir = path.join(ctx.config.videosDir, String(id));
    try {
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    } catch {
      /* папки нет */
    }
  }
  return { videos: byVideo.size, files, bytes };
}
