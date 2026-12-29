// Видео (тикет 27): приём из бота и из панели, версии файла, лента-доска, архив, карточка.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  BOARD_COLUMNS,
  IntakeError,
  PLATFORM_MAX_MB,
  VIDEO_STATUS_LABEL,
  boardColumn,
  canDeleteDraft,
  canFinishChoice,
  canReplaceFile,
  fmtSize,
  onBoard,
  timeLabel,
  videoTitle,
  type Choice,
  type ProbeInfo,
  type TimeKind,
} from "../domain/intake.ts";
import { canSeeVideo } from "../domain/permissions.ts";
import { PLATFORM_NAMES } from "../domain/settings.ts";
import { PLATFORMS, type Person, type Platform } from "../domain/types.ts";
import { FINAL_VIDEO_STATUSES, moveVideo, type VideoStatus } from "../domain/video.ts";
import type { NoteRef } from "../domain/notify.ts";
import { audit } from "./audit.ts";
import { iso, type Ctx } from "./context.ts";
import { UserError, activePeople, actorOf, getPerson, type PersonRow } from "./people.ts";
import { deliver } from "./notifications.ts";
import { getSection } from "./settings.ts";
import { enqueueTexts, textsView } from "./texts.ts";
import { approvalView, resubmittedWithFile } from "./approval.ts";
import { heldTexts } from "./text-versions.ts";
import { ensureThumb, thumbsOf, type Thumb } from "./thumbs.ts";
import { anyPublished, publicationsView } from "./publications.ts";
import { videoStats } from "./reports.ts";

export type VideoRow = {
  id: number;
  author_id: number;
  status: VideoStatus;
  status_at: string;
  title: string;
  comment: string;
  platforms: string;
  time_kind: TimeKind | null;
  time_at: string | null;
  language: string | null;
  source: "bot" | "panel";
  /** Шаги бота; note — «К Заметке?» (тикет 46), есть только когда впереди есть Заметки на 14 дней. */
  choice_step: "note" | "platforms" | "time" | "date" | null;
  note_id: number | null;
  choice_done_at: string | null;
  reminded_at: string | null;
  created_at: string;
  updated_at: string;
};

export type FileRow = {
  id: number;
  video_id: number;
  version: number;
  path: string;
  original_name: string;
  size: number;
  container: string;
  video_codec: string;
  width: number | null;
  height: number | null;
  duration_sec: number | null;
  telegram_file_id: string | null;
  source: "bot" | "panel";
  added_by: number | null;
  created_at: string;
  /** Файл удалён по сроку хранения (тикет 33); запись и кадр превью остаются. */
  deleted_at: string | null;
};

export type NewFile = { path: string; name: string; size: number; probe: ProbeInfo; telegramFileId?: string | null };

export const personOf = (p: PersonRow): Person => ({ id: p.id, role: p.role, publishMode: p.publish_mode });
const platformsOf = (v: VideoRow): Platform[] => {
  try {
    const a = JSON.parse(v.platforms);
    return PLATFORMS.filter((p) => Array.isArray(a) && a.includes(p));
  } catch {
    return [];
  }
};

export function getVideo(ctx: Ctx, id: number): VideoRow | undefined {
  return ctx.db.prepare("SELECT * FROM videos WHERE id = ?").get(id) as VideoRow | undefined;
}

export function currentFile(ctx: Ctx, videoId: number): FileRow | undefined {
  return ctx.db.prepare("SELECT * FROM video_files WHERE video_id = ? ORDER BY version DESC LIMIT 1").get(videoId) as FileRow | undefined;
}

/** Включённые в Настройках Площадки. */
export function enabledPlatforms(ctx: Ctx): Platform[] {
  const s = getSection(ctx, "platforms");
  return PLATFORMS.filter((p) => s[p].enabled);
}

/** Видео, которое человек может видеть; иначе 404 (не выдаём, что такое Видео есть). */
export function visibleVideo(ctx: Ctx, viewer: PersonRow, id: number): VideoRow {
  const v = getVideo(ctx, id);
  if (!v || !canSeeVideo(personOf(viewer), { authorId: v.author_id, status: v.status })) throw new UserError("Видео не найдено", "not_found", 404);
  return v;
}

/** Перенести файл в хранилище Видео: тот же диск — мгновенно (rename), иначе копия. */
function storeFile(ctx: Ctx, videoId: number, version: number, src: string, name: string): string {
  const dir = path.join(ctx.config.videosDir, String(videoId));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ext = (path.extname(name).toLowerCase().match(/^\.(mp4|mov|m4v)$/)?.[0]) ?? ".mp4";
  const dest = path.join(dir, `v${version}-${crypto.randomBytes(6).toString("hex")}${ext}`);
  try {
    fs.renameSync(src, dest);
  } catch {
    // Файл локального Bot API может принадлежать другому пользователю или лежать на другом диске.
    fs.copyFileSync(src, dest);
    try {
      fs.unlinkSync(src);
    } catch {
      /* чужой файл оставляем — его чистит сам Bot API */
    }
  }
  return dest;
}

function insertFile(ctx: Ctx, videoId: number, version: number, f: NewFile, stored: string, source: "bot" | "panel", by: number, now: string) {
  ctx.db
    .prepare(
      `INSERT INTO video_files (video_id, version, path, original_name, size, container, video_codec, width, height,
         duration_sec, telegram_file_id, source, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(videoId, version, stored, f.name, f.size, f.probe.container, f.probe.videoCodec, f.probe.width, f.probe.height,
      f.probe.durationSec, f.telegramFileId ?? null, source, by, now);
}

/**
 * Новое Видео. С выбором (панель или бот после «Готово») — сразу «Готовятся тексты» и задача работнику (Часть 4);
 * без выбора (бот, пока Оператор отмечает Площадки) — Черновик.
 */
export function createVideo(
  ctx: Ctx,
  author: PersonRow,
  o: { source: "bot" | "panel"; comment: string; file: NewFile; choice: Choice | null; platforms?: Platform[]; ip?: string; noteId?: number | null },
): VideoRow {
  const now = iso(ctx.now());
  const comment = o.comment.trim().slice(0, 2000);
  const status: VideoStatus = o.choice ? "texts_pending" : "draft";
  const platforms = o.choice?.platforms ?? o.platforms ?? [];
  ctx.db.exec("BEGIN");
  let id: number;
  try {
    const r = ctx.db
      .prepare(
        `INSERT INTO videos (author_id, status, status_at, title, comment, platforms, time_kind, time_at, source, choice_step,
           choice_done_at, note_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(author.id, status, now, videoTitle(comment, o.file.name), comment, JSON.stringify(platforms),
        o.choice?.time.kind ?? null, o.choice?.time.at ?? null, o.source, o.choice ? null : "platforms",
        o.choice ? now : null, o.noteId ?? null, now, now);
    id = Number(r.lastInsertRowid);
    insertFile(ctx, id, 1, o.file, storeFile(ctx, id, 1, o.file.path, o.file.name), o.source, author.id, now);
    if (o.choice) enqueueTexts(ctx, id, { by: author.id });
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  audit(ctx, actorOf(author, o.ip), "video_received",
    `Видео №${id} получено ${o.source === "bot" ? "от бота" : "из панели"}: ${o.file.name} (${fmtSize(o.file.size)}, ${o.file.probe.videoCodec || "видео"})`);
  return getVideo(ctx, id)!;
}

/**
 * Заменить файл (тикет 09, п. 4): новая версия, прежние — в истории. С Доработки Видео снова ждёт Одобрения.
 * textsHeld — Видео уже в плане выхода, а тексты по прежнему файлу: Публикации ждут решения (тикет 51).
 */
export async function replaceFile(ctx: Ctx, actor: PersonRow, videoId: number, f: NewFile, source: "bot" | "panel", ip?: string): Promise<{ version: number; resubmitted: boolean; textsHeld: boolean }> {
  const replaceable = () => {
    const x = visibleVideo(ctx, actor, videoId);
    if (!canReplaceFile(personOf(actor), { authorId: x.author_id, status: x.status }, anyPublished(ctx, x.id))) {
      throw new UserError("Заменить файл уже нельзя: Видео одобрено или закрыто");
    }
    return x;
  };
  let v = replaceable();
  const now = iso(ctx.now());
  const version = (currentFile(ctx, v.id)?.version ?? 0) + 1;
  // Большой файл может копироваться долго — до блокировки базы. За это время работник мог закончить тексты
  // или начать выпуск, поэтому под блокировкой всё проверяем снова.
  const stored = storeFile(ctx, v.id, version, f.path, f.name);
  ctx.db.exec("BEGIN IMMEDIATE");
  try {
    v = replaceable();
    insertFile(ctx, v.id, version, f, stored, source, actor.id, now);
    const next = v.status === "rework" ? moveVideo(v.status, "awaiting_approval") : v.status;
    ctx.db.prepare("UPDATE videos SET status = ?, status_at = CASE WHEN status = ? THEN status_at ELSE ? END, updated_at = ? WHERE id = ?")
      .run(next, next, now, now, v.id);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    fs.rmSync(stored, { force: true });
    throw e;
  }
  audit(ctx, actorOf(actor, ip), "video_file_replaced", `Видео №${v.id} «${v.title}»: файл заменён, версия ${version} (${f.name}, ${fmtSize(f.size)})`);
  const resubmitted = v.status === "rework";
  if (resubmitted) await resubmittedWithFile(ctx, actor.id, v.id, version);
  return { version, resubmitted, textsHeld: v.status === "approved" && heldTexts(ctx, v.id).length > 0 };
}

/** Закончить выбор Площадок и времени: Черновик → «Готовятся тексты». */
export function finishChoice(ctx: Ctx, actor: PersonRow, videoId: number, choice: Choice, ip?: string): VideoRow {
  const v = visibleVideo(ctx, actor, videoId);
  if (!canFinishChoice(personOf(actor), { authorId: v.author_id, status: v.status })) throw new UserError("Выбор для этого Видео уже сделан");
  const now = iso(ctx.now());
  const status = moveVideo(v.status, "texts_pending");
  ctx.db.exec("BEGIN");
  try {
    ctx.db
      .prepare(`UPDATE videos SET platforms = ?, time_kind = ?, time_at = ?, choice_step = NULL, choice_done_at = ?, status = ?,
        status_at = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(choice.platforms), choice.time.kind, choice.time.at ?? null, now, status, now, now, v.id);
    enqueueTexts(ctx, v.id, { by: actor.id });
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  audit(ctx, actorOf(actor, ip), "video_choice",
    `Видео №${v.id} «${v.title}»: ${choice.platforms.map((p) => PLATFORM_NAMES[p]).join(", ")} · выход ${timeLabel(choice.time.kind, choice.time.at ?? null)}`);
  return getVideo(ctx, v.id)!;
}

export function setComment(ctx: Ctx, videoId: number, comment: string): VideoRow {
  const v = getVideo(ctx, videoId)!;
  const c = comment.trim().slice(0, 2000);
  const name = currentFile(ctx, videoId)?.original_name ?? "";
  ctx.db.prepare("UPDATE videos SET comment = ?, title = ?, updated_at = ? WHERE id = ?").run(c, videoTitle(c, name), iso(ctx.now()), v.id);
  return getVideo(ctx, videoId)!;
}

/** Удалить Черновик вместе с файлами (только Админ). */
export function deleteDraft(ctx: Ctx, admin: PersonRow, videoId: number, ip?: string): void {
  const v = visibleVideo(ctx, admin, videoId);
  if (!canDeleteDraft(personOf(admin), v)) throw new UserError("Удалить можно только Черновик");
  ctx.db.prepare("DELETE FROM videos WHERE id = ?").run(v.id);
  fs.rmSync(path.join(ctx.config.videosDir, String(v.id)), { recursive: true, force: true });
  const author = getPerson(ctx, v.author_id);
  audit(ctx, actorOf(admin, ip), "video_draft_deleted", `Черновик №${v.id} «${v.title}» (${author?.display_name ?? "—"}) удалён`);
}

/** Уведомление одному человеку: в панели всегда, в Telegram — по его галочкам. */
export async function notifyPerson(ctx: Ctx, p: PersonRow, kind: string, title: string, body: string, icon = "🔔", ref: NoteRef = {}): Promise<void> {
  await deliver(ctx, [p], { kind, title, body, icon, ...ref });
}

// ---------- лента-доска и архив

export type VideoCard = {
  id: number;
  title: string;
  authorId: number;
  author: string;
  status: VideoStatus;
  statusLabel: string;
  column: string;
  when: string;
  platforms: Platform[];
  source: "bot" | "panel";
  createdAt: string;
  statusAt: string;
  /** Кадр текущей версии файла (тикет 44): адрес /api/videos/:id/thumb?v=…, размеры — для формы превью. */
  thumb: Thumb | null;
};

function names(ctx: Ctx): Map<number, string> {
  const rows = ctx.db.prepare("SELECT id, display_name FROM people").all() as { id: number; display_name: string }[];
  return new Map(rows.map((r) => [r.id, r.display_name]));
}

function card(v: VideoRow, who: Map<number, string>, thumbs: Map<number, Thumb>): VideoCard {
  return {
    id: v.id,
    title: v.title,
    authorId: v.author_id,
    author: who.get(v.author_id) ?? "—",
    status: v.status,
    statusLabel: VIDEO_STATUS_LABEL[v.status],
    column: boardColumn(v.status),
    when: v.status === "draft" ? "выбор не закончен" : `выход ${timeLabel(v.time_kind, v.time_at)}`,
    platforms: platformsOf(v),
    source: v.source,
    createdAt: v.created_at,
    statusAt: v.status_at,
    thumb: thumbs.get(v.id) ?? null,
  };
}

/** Статусы Публикаций для точек на доске и фильтра «Ошибки» (тикет 30). */
function withPubs(ctx: Ctx, items: VideoCard[]): (VideoCard & { pubs: Partial<Record<Platform, string>>; pubError: boolean })[] {
  if (!items.length) return [];
  const rows = ctx.db.prepare(`SELECT video_id, platform, status FROM publications WHERE video_id IN (${items.map(() => "?").join(",")})`)
    .all(...items.map((i) => i.id)) as { video_id: number; platform: Platform; status: string }[];
  return items.map((i) => {
    const pubs: Partial<Record<Platform, string>> = {};
    for (const r of rows) if (r.video_id === i.id) pubs[r.platform] = r.status;
    return { ...i, pubs, pubError: Object.values(pubs).some((s) => s === "error" || s === "waiting_connection") };
  });
}

/** Доска по статусам. Оператор видит только свои Видео; в «Готово» — последние 7 дней. */
export function board(ctx: Ctx, viewer: PersonRow) {
  const own = viewer.role !== "admin";
  const rows = ctx.db
    .prepare(`SELECT * FROM videos ${own ? "WHERE author_id = ?" : ""} ORDER BY created_at DESC, id DESC LIMIT 500`)
    .all(...(own ? [viewer.id] : [])) as VideoRow[];
  const now = ctx.now();
  const who = names(ctx);
  const shown = rows.filter((v) => onBoard(v.status, new Date(v.status_at), now));
  const thumbs = thumbsOf(ctx, shown.map((v) => v.id));
  const items = withPubs(ctx, shown.map((v) => card(v, who, thumbs)));
  return {
    columns: BOARD_COLUMNS.map((c) => ({ ...c, items: items.filter((i) => i.column === c.id) })),
    counts: {
      all: items.length,
      waiting: items.filter((i) => i.column === "waiting" || i.column === "rework").length,
      live: items.filter((i) => i.column === "live").length,
      errors: items.filter((i) => i.status === "texts_error" || i.pubError).length,
    },
  };
}

/** Архив: все Видео с поиском и фильтрами по статусу и Оператору (Оператору — только свои). */
export function archive(ctx: Ctx, viewer: PersonRow, f: { status?: string; author?: number; q?: string; before?: number }) {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (viewer.role !== "admin") {
    where.push("author_id = ?");
    args.push(viewer.id);
  } else if (f.author) {
    where.push("author_id = ?");
    args.push(f.author);
  }
  if (f.status && f.status in VIDEO_STATUS_LABEL) {
    where.push("status = ?");
    args.push(f.status);
  }
  if (f.q?.trim()) {
    where.push("(title LIKE ? OR comment LIKE ?)");
    const like = `%${f.q.trim()}%`;
    args.push(like, like);
  }
  if (f.before) {
    where.push("id < ?");
    args.push(f.before);
  }
  const rows = ctx.db
    .prepare(`SELECT * FROM videos ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT 100`)
    .all(...args) as VideoRow[];
  const who = names(ctx);
  const authors =
    viewer.role === "admin"
      ? activePeople(ctx).map((p) => ({ id: p.id, name: p.display_name, role: p.role }))
      : [];
  const thumbs = thumbsOf(ctx, rows.map((v) => v.id));
  return { items: rows.map((v) => card(v, who, thumbs)), authors, statuses: Object.entries(VIDEO_STATUS_LABEL).map(([id, label]) => ({ id, label })) };
}

/** Всё для карточки Видео. */
export function videoView(ctx: Ctx, viewer: PersonRow, id: number) {
  const v = visibleVideo(ctx, viewer, id);
  const files = ctx.db.prepare("SELECT * FROM video_files WHERE video_id = ? ORDER BY version DESC").all(v.id) as FileRow[];
  const who = names(ctx);
  const author = getPerson(ctx, v.author_id);
  const me = personOf(viewer);
  const ref = { authorId: v.author_id, status: v.status };
  const settings = getSection(ctx, "platforms");
  const enabled = enabledPlatforms(ctx);
  return {
    ...card(v, who, thumbsOf(ctx, [v.id])),
    comment: v.comment,
    time: { kind: v.time_kind, at: v.time_at, label: timeLabel(v.time_kind, v.time_at) },
    choiceStep: v.choice_step,
    authorRole: author?.role ?? "operator",
    authorMode: author?.publish_mode ?? "after_approval",
    language: v.language,
    platformLanguages: Object.fromEntries(PLATFORMS.map((p) => [p, settings[p].language])),
    enabledPlatforms: enabled,
    platformMaxMb: PLATFORM_MAX_MB,
    files: files.map((f) => ({
      version: f.version,
      name: f.original_name,
      size: f.size,
      container: f.container,
      codec: f.video_codec,
      width: f.width,
      height: f.height,
      durationSec: f.duration_sec,
      source: f.source,
      addedBy: f.added_by ? who.get(f.added_by) ?? "—" : "—",
      createdAt: f.created_at,
      deletedAt: f.deleted_at,
    })),
    // Когда файлы удалятся по сроку хранения (тикет 33): только у Завершено / Отклонено / Отозвано.
    filesDeleteAt: FINAL_VIDEO_STATUSES.includes(v.status)
      ? iso(new Date(Date.parse(v.status_at) + getSection(ctx, "storage").deleteAfterDays * 86_400_000))
      : null,
    texts: textsView(ctx, viewer, v),
    approval: approvalView(ctx, viewer, v),
    publications: publicationsView(ctx, viewer, v),
    // Цифры и «🚀 Залетело» (тикет 38): видят те же, кто видит само Видео, — автор и Админ.
    stats: videoStats(ctx, v.id),
    can: {
      replace: canReplaceFile(me, ref, anyPublished(ctx, v.id)),
      finishChoice: canFinishChoice(me, ref),
      deleteDraft: canDeleteDraft(me, v),
    },
  };
}

/** Кадр версии для превью: только тем, кто видит Видео. Кадра ещё нет — снимается сейчас. */
export async function thumbFor(ctx: Ctx, viewer: PersonRow, id: number, version?: number): Promise<string> {
  const v = visibleVideo(ctx, viewer, id);
  const f = version
    ? (ctx.db.prepare("SELECT * FROM video_files WHERE video_id = ? AND version = ?").get(v.id, version) as FileRow | undefined)
    : currentFile(ctx, v.id);
  const out = f ? await ensureThumb(ctx, f) : null;
  if (!out) throw new UserError("Превью нет", "not_found", 404);
  return out;
}

/** Файл версии для просмотра в карточке. */
export function fileFor(ctx: Ctx, viewer: PersonRow, id: number, version?: number): FileRow {
  const v = visibleVideo(ctx, viewer, id);
  const f = version
    ? (ctx.db.prepare("SELECT * FROM video_files WHERE video_id = ? AND version = ?").get(v.id, version) as FileRow | undefined)
    : currentFile(ctx, v.id);
  if (f?.deleted_at) throw new UserError("Файл удалён по сроку хранения", "not_found", 404);
  if (!f || !fs.existsSync(f.path)) throw new UserError("Файл не найден", "not_found", 404);
  return f;
}

export { IntakeError };
