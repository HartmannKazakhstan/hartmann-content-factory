// По какой версии файла написан текст Площадки (тикет 51). Текст от другой версии молча не выходит:
// Публикация ждёт, пока его перепишут по новому файлу или человек осознанно оставит прежний (accepted_version).
import { PLATFORMS, type Platform } from "../domain/types.ts";
import type { Ctx } from "./context.ts";

/**
 * Условие для строки `t` таблицы video_texts: файл с тех пор заменили, и прежний текст для новой версии не оставляли.
 * У текстов, написанных до миграции 18, версии нет (NULL) — их выпуск не держим.
 */
const otherVersion = (version: string) => `${version} IS NOT NULL
  AND ${version} <> (SELECT MAX(f.version) FROM video_files f WHERE f.video_id = t.video_id)
  AND t.accepted_version IS NOT (SELECT MAX(f.version) FROM video_files f WHERE f.video_id = t.video_id)`;

/** Условие для запроса к publications (`pub` — имя таблицы в запросе): текст этой Публикации ждёт решения. */
export const textOnHold = (pub = "publications") => `EXISTS (SELECT 1 FROM video_texts t WHERE t.video_id = ${pub}.video_id AND t.platform = ${pub}.platform
  AND ${otherVersion("t.file_version")})`;

const list = (ctx: Ctx, videoId: number, version: string): Platform[] => {
  const rows = ctx.db.prepare(`SELECT t.platform FROM video_texts t JOIN videos v ON v.id = t.video_id WHERE t.video_id = ? AND ${otherVersion(version)}`)
    .all(videoId) as { platform: Platform }[];
  return PLATFORMS.filter((p) => rows.some((r) => r.platform === p));
};

/** Площадки, чьи Публикации ждут решения о тексте. */
export const heldTexts = (ctx: Ctx, videoId: number): Platform[] => list(ctx, videoId, "t.file_version");

/** Площадки для предупреждения «тексты по прежнему файлу»; у старых строк без версии смотрим на версию Расшифровки. */
export const staleTexts = (ctx: Ctx, videoId: number): Platform[] => list(ctx, videoId, "COALESCE(t.file_version, v.transcript_version)");

/** Человек видел текущую версию файла и оставил прежние тексты. */
export function acceptTexts(ctx: Ctx, videoId: number, version: number): void {
  ctx.db.prepare("UPDATE video_texts SET accepted_version = ? WHERE video_id = ?").run(version, videoId);
}
