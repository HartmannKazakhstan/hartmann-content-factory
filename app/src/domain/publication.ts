// Статусы Публикации по тикету 09:
// Запланирована → Публикуется (с автоповторами) → Вышла; также Ошибка, Ждёт подключения Площадки, Отменена.
import type { Platform } from "./types.ts";

export type PublicationStatus =
  | "scheduled"
  | "publishing"
  | "published"
  | "error"
  | "waiting_connection"
  | "cancelled";

const transitions: Record<PublicationStatus, PublicationStatus[]> = {
  scheduled: ["publishing", "cancelled", "waiting_connection"],
  publishing: ["published", "error", "waiting_connection"],
  error: ["publishing", "cancelled"], // кнопка «Повторить»
  waiting_connection: ["scheduled", "cancelled"], // после переподключения выходит сама
  published: [],
  cancelled: [],
};

/** Автоповтор: 3 раза за ~30 минут, не настраивается. */
export const AUTO_RETRIES = 3;

export function canMovePublication(from: PublicationStatus, to: PublicationStatus): boolean {
  return transitions[from].includes(to);
}

/** Что делать после неудачной попытки номер `attempt` (1, 2, 3, 4…). */
export function afterFailedAttempt(attempt: number, accessExpired: boolean): PublicationStatus {
  if (accessExpired) return "waiting_connection";
  return attempt <= AUTO_RETRIES ? "publishing" : "error";
}

/** Тексты вышедшей Публикации можно править через API только здесь (тикет 14). */
const EDITABLE_AFTER_PUBLISH: Platform[] = ["youtube", "facebook", "telegram"];

export function canEditPublishedTexts(platform: Platform): boolean {
  return EDITABLE_AFTER_PUBLISH.includes(platform);
}
