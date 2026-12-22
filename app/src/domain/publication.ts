// Статусы Публикации по тикету 09:
// Запланирована → Публикуется (с автоповторами) → Вышла; также Ошибка, Ждёт подключения Площадки, Отменена.
import type { Platform } from "./types.ts";

export type PublicationStatus =
  | "scheduled"
  | "publishing"
  | "published"
  | "error"
  | "waiting_connection"
  | "cancelled"
  | "deleted";

export const PUBLICATION_STATUS_LABEL: Record<PublicationStatus, string> = {
  scheduled: "Запланирована",
  publishing: "Публикуется",
  published: "Вышла",
  error: "Ошибка",
  waiting_connection: "Ждёт подключения",
  cancelled: "Отменена",
  deleted: "Удалена",
};

const transitions: Record<PublicationStatus, PublicationStatus[]> = {
  scheduled: ["publishing", "cancelled", "waiting_connection"],
  publishing: ["published", "error", "waiting_connection", "scheduled"], // scheduled — ждёт автоповтора, можно отменить
  error: ["scheduled", "cancelled"], // кнопка «Повторить» — снова в очередь
  waiting_connection: ["scheduled", "cancelled"], // после переподключения выходит сама
  published: ["deleted"], // «Удалить с Площадки»
  cancelled: [],
  deleted: [],
};

/** Автоповтор: 3 раза за ~30 минут, не настраивается. */
export const AUTO_RETRIES = 3;
/** Пауза между автоповторами: 3 × 10 мин ≈ 30 мин. */
export const RETRY_DELAY_MS = 10 * 60_000;

export const FINAL_PUBLICATION_STATUSES: PublicationStatus[] = ["published", "cancelled", "deleted"];

export function canMovePublication(from: PublicationStatus, to: PublicationStatus): boolean {
  return transitions[from].includes(to);
}

export function movePublication(from: PublicationStatus, to: PublicationStatus): PublicationStatus {
  if (!canMovePublication(from, to)) throw new Error(`Публикацию нельзя перевести из «${from}» в «${to}»`);
  return to;
}

/** Что делать после неудачной попытки номер `attempt` (1, 2, 3, 4…). */
export function afterFailedAttempt(attempt: number, accessExpired: boolean): PublicationStatus {
  if (accessExpired) return "waiting_connection";
  return attempt <= AUTO_RETRIES ? "scheduled" : "error";
}

/** Тексты вышедшей Публикации можно править через API только здесь (тикет 14). */
const EDITABLE_AFTER_PUBLISH: Platform[] = ["youtube", "facebook", "telegram"];

export function canEditPublishedTexts(platform: Platform): boolean {
  return EDITABLE_AFTER_PUBLISH.includes(platform);
}

/** Надпись на кнопке обновления вышедшего текста. */
export const UPDATE_LABEL: Partial<Record<Platform, string>> = {
  youtube: "Обновить на YouTube",
  facebook: "Обновить в Facebook",
  telegram: "Обновить в канале",
};

/** Почему вышедший текст не поправить через API (тикет 14). */
export const NO_EDIT_NOTE: Partial<Record<Platform, string>> = {
  instagram: "Instagram не даёт менять вышедший пост через API — исправить можно только в приложении.",
  threads: "Threads не даёт менять вышедший пост через API — исправить можно только в приложении.",
  tiktok: "После выхода TikTok не даёт менять текст — исправить можно только в приложении.",
};

/** Удалить вышедший пост через API можно здесь; Instagram и TikTok (Buffer) — только в приложении. */
const DELETABLE: Platform[] = ["youtube", "facebook", "telegram", "threads"];

export function canDeletePublished(platform: Platform): boolean {
  return DELETABLE.includes(platform);
}

export const NO_DELETE_NOTE: Partial<Record<Platform, string>> = {
  instagram: "Instagram не даёт удалять пост через API — удалите в приложении.",
  tiktok: "Buffer не удаляет вышедший пост из TikTok — удалите в приложении TikTok.",
};

// ---------- срок доступа к Площадке (тикеты 01, 25)

/** Предупреждать за 7 дней до конца доступа. */
export const WARN_BEFORE_MS = 7 * 86_400_000;
/** Продлевать токен, когда до конца осталось меньше 10 дней (~на 50-й день из 60). */
export const RENEW_BEFORE_MS = 10 * 86_400_000;

export type AccessState = "ok" | "renew" | "warn" | "expired";

/** Что делать с доступом: ничего, продлить, предупредить (продлить не вышло) или он уже истёк. */
export function accessState(expiresAt: Date | null, now: Date): AccessState {
  if (!expiresAt) return "ok";
  const left = expiresAt.getTime() - now.getTime();
  if (left <= 0) return "expired";
  if (left <= WARN_BEFORE_MS) return "warn";
  if (left <= RENEW_BEFORE_MS) return "renew";
  return "ok";
}
