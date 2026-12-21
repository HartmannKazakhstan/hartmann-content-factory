// Статусы Видео по тикету 09:
// Черновик → Готовятся тексты → Ждёт Одобрения ⇄ На Доработке → Одобрено/Принято → Завершено;
// также Отклонено, Отозвано, Ошибка текстов.
import type { Person } from "./types.ts";

export type VideoStatus =
  | "draft"
  | "texts_pending"
  | "texts_error"
  | "awaiting_approval"
  | "rework"
  | "approved"
  | "completed"
  | "rejected"
  | "withdrawn";

export const FINAL_VIDEO_STATUSES: VideoStatus[] = ["completed", "rejected", "withdrawn"];

const transitions: Record<VideoStatus, VideoStatus[]> = {
  draft: ["texts_pending"],
  texts_pending: ["awaiting_approval", "approved", "texts_error"],
  texts_error: ["texts_pending"],
  awaiting_approval: ["approved", "rejected", "rework", "withdrawn", "texts_pending"],
  rework: ["awaiting_approval", "texts_pending", "withdrawn"],
  approved: ["completed"],
  completed: [],
  rejected: [],
  withdrawn: [],
};

export function canMoveVideo(from: VideoStatus, to: VideoStatus): boolean {
  return transitions[from].includes(to);
}

export function moveVideo(from: VideoStatus, to: VideoStatus): VideoStatus {
  if (!canMoveVideo(from, to)) throw new Error(`Видео нельзя перевести из «${from}» в «${to}»`);
  return to;
}

/** Куда идёт Видео, когда тексты готовы: Админ и Оператор «сразу» — без Одобрения. */
export function statusAfterTexts(author: Person): VideoStatus {
  if (author.role === "admin" || author.publishMode === "immediate") return "approved";
  return "awaiting_approval";
}
