// Одобрение (тикет 29, по тикету 09 п. 3–4 и тикету 11): кто решает, что можно после решения. Чистые функции.
import { IntakeError, normalizeChoice, type Choice } from "./intake.ts";
import type { Person, Platform } from "./types.ts";
import type { VideoStatus } from "./video.ts";

export type DecisionKind = "approved" | "rework" | "rejected" | "withdrawn" | "resubmitted" | "proposal";

export const DECISION_LABEL: Record<DecisionKind, string> = {
  approved: "Одобрено",
  rework: "На Доработку",
  rejected: "Отклонено",
  withdrawn: "Отозвано",
  resubmitted: "Снова на Одобрение",
  proposal: "Площадки и время изменены",
};

type Ref = { authorId: number; status: VideoStatus };

// Решает Админ, пока Видео ждёт Одобрения; отзывает Оператор своё до Одобрения — permissions.ts.
export { canApprove as canDecide, canWithdraw } from "./permissions.ts";

/** С Доработки автор (или Админ) снова отправляет Видео на Одобрение — без замены файла, если поправил только тексты. */
export function canResubmit(actor: Person, video: Ref): boolean {
  return video.status === "rework" && (actor.role === "admin" || video.authorId === actor.id);
}

/**
 * Площадки и время при Одобрении: те же правила, что у выбора Оператора, но точное время,
 * которое уже прошло к Одобрению, значит «сразу» (тикет 09, п. 5).
 */
export function normalizeApproval(input: unknown, enabled: Platform[], sizeBytes: number, now: Date): Choice {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, any>;
  const t = o.time && typeof o.time === "object" ? o.time : {};
  if (t.kind === "exact") {
    const at = new Date(String(t.at ?? ""));
    if (!Number.isNaN(at.getTime()) && at.getTime() <= now.getTime()) return normalizeChoice({ ...o, time: { kind: "now" } }, enabled, sizeBytes, now);
  }
  return normalizeChoice(o, enabled, sizeBytes, now);
}

/** Комментарий решения: для Доработки обязателен (Оператору надо знать, что править), причина отказа — нет. */
export function decisionComment(kind: "rework" | "rejected", raw: unknown): string {
  const c = String(raw ?? "").trim().slice(0, 2000);
  if (kind === "rework" && !c) throw new IntakeError("Напишите, что поправить — Оператор увидит это в Telegram");
  return c;
}

/** «ждёт 14 ч», «ждёт 20 мин», «ждёт 2 дн». */
export function waitLabel(since: Date, now: Date): string {
  const min = Math.max(0, Math.round((now.getTime() - since.getTime()) / 60_000));
  if (min < 60) return `ждёт ${Math.max(1, min)} мин`;
  const h = Math.floor(min / 60);
  if (h < 48) return `ждёт ${h} ч`;
  return `ждёт ${Math.floor(h / 24)} дн`;
}
