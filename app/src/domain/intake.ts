// Приём Видео (тикет 27): правила, общие для бота, панели и сервера. Чистые функции.
// Источники решений: тикет 09 (путь Видео, замена файла), 11 (доска, архив), 20 (загрузка из браузера).
import { PLATFORMS, type Person, type Platform } from "./types.ts";
import { FINAL_VIDEO_STATUSES, type VideoStatus } from "./video.ts";
import { KZ_OFFSET_MIN } from "./slots.ts";

export const MB = 1024 * 1024;

/** Лимиты Площадок на размер файла (тикеты 20, 30): больше — галочка Площадки снимается с предупреждением.
 *  Facebook: Reels и /videos — берём 1 ГБ (Meta называет 2 ГБ, но для file_url и Reels через сторонние сервисы — 1 ГБ).
 *  TikTok через Buffer: до 1 ГБ (справка Buffer). Проверить на сервере первыми настоящими Публикациями. */
export const PLATFORM_MAX_MB: Partial<Record<Platform, number>> = { instagram: 300, threads: 1024, facebook: 1024, tiktok: 1024 };

export function fmtLimit(mb: number): string {
  return mb >= 1024 ? `${mb / 1024} ГБ` : `${mb} МБ`;
}

/** Напоминание о незаконченном выборе в боте (тикет 09). */
export const REMINDER_MS = 30 * 60_000;
/** Недокачанная загрузка из панели удаляется через сутки (тикет 20). */
export const UPLOAD_TTL_MS = 24 * 3600_000;
/** Не больше 2 незавершённых загрузок на человека (тикет 20). */
export const MAX_OPEN_UPLOADS = 2;
/** Запас места на диске сверх размера файла (тикет 20). */
export const DISK_RESERVE_BYTES = 5 * 1024 * MB;
/** Сколько дней Видео лежит в колонке «Готово», дальше — только в архиве (тикет 11). */
export const DONE_DAYS = 7;

export type TimeKind = "now" | "next_slot" | "exact";
export type Choice = { platforms: Platform[]; time: { kind: TimeKind; at?: string | null } };

// ---------- Площадки и размер файла

export function tooBigFor(platform: Platform, sizeBytes: number): boolean {
  const max = PLATFORM_MAX_MB[platform];
  return max !== undefined && sizeBytes > max * MB;
}

/** Какие Площадки отметить сразу: все включённые, кроме тех, чей лимит файл превышает. */
export function defaultPlatforms(enabled: Platform[], sizeBytes: number): { checked: Platform[]; tooBig: Platform[] } {
  const checked: Platform[] = [];
  const tooBig: Platform[] = [];
  for (const p of PLATFORMS) {
    if (!enabled.includes(p)) continue;
    (tooBigFor(p, sizeBytes) ? tooBig : checked).push(p);
  }
  return { checked, tooBig };
}

export class IntakeError extends Error {}

/** Проверить выбор Оператора: Площадки включены и подходят по размеру, время понятно. */
export function normalizeChoice(input: unknown, enabled: Platform[], sizeBytes: number, now: Date): Choice {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, any>;
  const raw = Array.isArray(o.platforms) ? o.platforms : [];
  const platforms = PLATFORMS.filter((p) => raw.includes(p));
  if (platforms.length === 0) throw new IntakeError("Отметьте хотя бы одну Площадку");
  for (const p of platforms) {
    if (!enabled.includes(p)) throw new IntakeError(`Площадка ${p} выключена в Настройках`);
    if (tooBigFor(p, sizeBytes)) throw new IntakeError(`Файл больше лимита Площадки ${p} (${PLATFORM_MAX_MB[p]} МБ)`);
  }
  const t = o.time && typeof o.time === "object" ? o.time : {};
  if (t.kind === "now" || t.kind === "next_slot") return { platforms, time: { kind: t.kind } };
  if (t.kind === "exact") {
    const at = new Date(String(t.at ?? ""));
    if (Number.isNaN(at.getTime())) throw new IntakeError("Укажите дату и время выхода");
    if (at.getTime() <= now.getTime()) throw new IntakeError("Дата и время выхода уже прошли");
    return { platforms, time: { kind: "exact", at: at.toISOString() } };
  }
  throw new IntakeError("Выберите время: Сейчас, Ближайший Слот или дата");
}

// ---------- Дата из сообщения бота: «24.12 18:00», «24.12.2026 9:30», «завтра 10:00», «сегодня 19:00»

/** Время по Астане (UTC+5). Без года — ближайшая такая дата в будущем. Возвращает null, если не понял. */
export function parseLocalDateTime(text: string, now: Date, offsetMin = KZ_OFFSET_MIN): Date | null {
  const s = text.trim().toLowerCase().replace(/\s+/g, " ");
  const local = new Date(now.getTime() + offsetMin * 60_000);
  let y = local.getUTCFullYear();
  let mo = local.getUTCMonth();
  let d = local.getUTCDate();
  let explicitYear = false;
  let rest: string;
  const rel = /^(сегодня|завтра|послезавтра)\s+(.+)$/.exec(s);
  const dm = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{2}|\d{4}))?\s+(.+)$/.exec(s);
  if (rel) {
    d += rel[1] === "сегодня" ? 0 : rel[1] === "завтра" ? 1 : 2;
    rest = rel[2]!;
  } else if (dm) {
    d = Number(dm[1]);
    mo = Number(dm[2]) - 1;
    if (dm[3]) {
      y = Number(dm[3].length === 2 ? `20${dm[3]}` : dm[3]);
      explicitYear = true;
    }
    rest = dm[4]!;
  } else return null;
  const tm = /^(\d{1,2})[:.](\d{2})$/.exec(rest);
  if (!tm) return null;
  const h = Number(tm[1]);
  const mi = Number(tm[2]);
  if (h > 23 || mi > 59 || mo < 0 || mo > 11 || d < 1) return null;
  const make = (yy: number) => {
    const t = Date.UTC(yy, mo, d, h, mi) - offsetMin * 60_000;
    const back = new Date(t + offsetMin * 60_000);
    return back.getUTCDate() === d || rel ? new Date(t) : null; // 31.02 и подобное — не дата
  };
  let at = make(y);
  if (!at) return null;
  if (!rel && !explicitYear && at.getTime() <= now.getTime()) at = make(y + 1);
  return at;
}

/** «24.12 18:00» по Астане — для сообщений бота и панели. */
export function fmtLocal(iso: string | Date, offsetMin = KZ_OFFSET_MIN): string {
  const t = new Date(new Date(iso).getTime() + offsetMin * 60_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(t.getUTCDate())}.${p(t.getUTCMonth() + 1)} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`;
}

export function timeLabel(kind: TimeKind | null, at: string | null): string {
  if (kind === "now") return "сейчас";
  if (kind === "next_slot") return "ближайший Слот";
  if (kind === "exact" && at) return fmtLocal(at);
  return "не выбрано";
}

// ---------- Видео

/** Название Видео до текстов ИИ: первая строка комментария или имя файла. */
export function videoTitle(comment: string, fileName: string): string {
  const line = comment.split("\n").map((l) => l.trim()).find(Boolean);
  const base = line || fileName.replace(/\.[^.]+$/, "").trim() || "Видео";
  return base.length > 60 ? base.slice(0, 59).trimEnd() + "…" : base;
}

export function fmtSize(bytes: number): string {
  if (bytes >= 1024 * MB) return `${(bytes / (1024 * MB)).toFixed(1).replace(".", ",")} ГБ`;
  return `${Math.max(1, Math.round(bytes / MB))} МБ`;
}

export function fmtDuration(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "—";
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Заменить файл Видео (тикет 09, п. 4): Админ — пока Видео не закрыто; Оператор — своё,
 * в Режиме «после Одобрения» — до Одобрения, в Режиме «сразу» — пока не вышла ни одна Публикация.
 */
export function canReplaceFile(actor: Person, video: { authorId: number; status: VideoStatus }, anyPublished = false): boolean {
  if (FINAL_VIDEO_STATUSES.includes(video.status)) return false;
  if (actor.role === "admin") return !(video.status === "approved" && anyPublished);
  if (video.authorId !== actor.id) return false;
  if (["draft", "texts_pending", "texts_error", "awaiting_approval", "rework"].includes(video.status)) return true;
  return video.status === "approved" && actor.publishMode === "immediate" && !anyPublished;
}

/** Черновик удаляет Админ (тикет 09, п. 1). */
export function canDeleteDraft(actor: Person, video: { status: VideoStatus }): boolean {
  return actor.role === "admin" && video.status === "draft";
}

/** Закончить выбор Площадок и времени (бот или карточка Черновика): автор или Админ. */
export function canFinishChoice(actor: Person, video: { authorId: number; status: VideoStatus }): boolean {
  return video.status === "draft" && (actor.role === "admin" || video.authorId === actor.id);
}

// ---------- Лента-доска (тикет 11)

export type BoardColumn = "drafts" | "waiting" | "rework" | "live" | "done";
export const BOARD_COLUMNS: { id: BoardColumn; title: string }[] = [
  { id: "drafts", title: "Черновики и тексты" },
  { id: "waiting", title: "Ждут Одобрения" },
  { id: "rework", title: "На Доработке" },
  { id: "live", title: "Выходят" },
  { id: "done", title: "Готово · 7 дней" },
];

export function boardColumn(status: VideoStatus): BoardColumn {
  switch (status) {
    case "draft":
    case "texts_pending":
    case "texts_error":
      return "drafts";
    case "awaiting_approval":
      return "waiting";
    case "rework":
      return "rework";
    case "approved":
      return "live";
    default:
      return "done";
  }
}

/** Лежит ли Видео на доске: закрытые — только 7 дней, дальше архив. */
export function onBoard(status: VideoStatus, statusAt: Date, now: Date): boolean {
  if (boardColumn(status) !== "done") return true;
  return now.getTime() - statusAt.getTime() <= DONE_DAYS * 86_400_000;
}

export const VIDEO_STATUS_LABEL: Record<VideoStatus, string> = {
  draft: "Черновик",
  texts_pending: "Готовятся тексты",
  texts_error: "Ошибка текстов",
  awaiting_approval: "Ждёт Одобрения",
  rework: "На Доработке",
  approved: "Выходит",
  completed: "Завершено",
  rejected: "Отклонено",
  withdrawn: "Отозвано",
};

// ---------- Проверка файла ffprobe (тикет 20): видеопоток, MP4/MOV; HEVC с iPhone — тоже

export type ProbeInfo = {
  container: string;
  videoCodec: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
};

export type ProbeResult = { ok: true; info: ProbeInfo } | { ok: false; reason: string };

/** Разобрать вывод `ffprobe -print_format json -show_format -show_streams`. */
export function checkProbe(json: unknown): ProbeResult {
  const j = (json && typeof json === "object" ? json : {}) as { format?: any; streams?: any[] };
  const formatName = String(j.format?.format_name ?? "");
  const streams = Array.isArray(j.streams) ? j.streams : [];
  const video = streams.find((s) => s?.codec_type === "video" && !s?.disposition?.attached_pic);
  if (!video) return { ok: false, reason: "в файле нет видео" };
  const fam = formatName.split(",");
  if (!fam.includes("mov") && !fam.includes("mp4")) return { ok: false, reason: `нужен файл MP4 или MOV, а это «${formatName || "неизвестно"}»` };
  // iPhone пишет вертикальное видео как 1920×1080 с поворотом на 90° — показываем как его видит человек.
  const rot = Number(
    video.side_data_list?.find((d: any) => d?.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0,
  );
  let width = Number(video.width) || null;
  let height = Number(video.height) || null;
  if (Math.abs(rot) % 180 === 90) [width, height] = [height, width];
  const dur = Number(j.format?.duration ?? video.duration);
  const name = String(j.format?.filename ?? "").toLowerCase();
  const brand = String(j.format?.tags?.major_brand ?? "").trim().toLowerCase();
  return {
    ok: true,
    info: {
      container: brand === "qt" || (!brand && name.endsWith(".mov")) ? "MOV" : "MP4",
      videoCodec: String(video.codec_name ?? "").toUpperCase().replace("H264", "H.264"),
      width,
      height,
      durationSec: Number.isFinite(dur) ? Math.round(dur * 10) / 10 : null,
    },
  };
}

/** Можно ли начать загрузку: размер, место на диске, незавершённые загрузки. Возвращает текст отказа или null. */
export function uploadProblem(o: { size: number; maxMb: number; freeBytes: number | null; openUploads: number }): string | null {
  if (!Number.isFinite(o.size) || o.size <= 0) return "Пустой файл";
  if (o.size > o.maxMb * MB) return `Файл ${fmtSize(o.size)} — больше лимита ${o.maxMb} МБ`;
  if (o.openUploads >= MAX_OPEN_UPLOADS) return `Уже идут ${o.openUploads} загрузки — дождитесь их или удалите недокачанные`;
  if (o.freeBytes !== null && o.freeBytes < o.size + DISK_RESERVE_BYTES) return "На сервере мало места для этого файла — сообщите Админу";
  return null;
}
