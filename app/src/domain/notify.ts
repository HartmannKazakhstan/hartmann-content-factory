// «Мои уведомления» (тикеты 09, 26): какие события человек хочет получать ещё и в Telegram.
// В панели Уведомления приходят всегда. Значения по умолчанию — таблица тикета 09.
import type { Role } from "./types.ts";

export type NotifyEvent = {
  id: string;
  label: string;
  hint?: string;
  roles: Role[];
  /** Виды Уведомлений (notifications.kind), которые относятся к событию. */
  kinds: string[];
};

export const NOTIFY_EVENTS: NotifyEvent[] = [
  { id: "texts_ready", label: "Видео получено, тексты готовы", hint: "«выход в …»", roles: ["operator"], kinds: ["texts_ready"] },
  { id: "approval_waiting", label: "Видео ждёт Одобрения", roles: ["admin"], kinds: ["approval_waiting"] },
  { id: "decision", label: "Одобрено, отклонено или на Доработку", hint: "с причиной или комментарием", roles: ["operator"], kinds: ["approved", "rejected", "rework"] },
  { id: "published", label: "Публикация вышла", hint: "со ссылкой", roles: ["operator"], kinds: ["published"] },
  { id: "all_published", label: "Все Публикации Видео вышли", hint: "одной сводкой", roles: ["admin"], kinds: ["all_published"] },
  { id: "errors", label: "Ошибка Публикации или текстов", roles: ["admin", "operator"], kinds: ["publish_error", "texts_error"] },
  { id: "platform_access", label: "Доступ к Площадке истекает или истёк", hint: "за 7 дней и в день истечения", roles: ["admin"], kinds: ["platform_expiring", "platform_expired", "platform_connected"] },
  { id: "report_ready", label: "Готов Отчёт аналитики", roles: ["admin"], kinds: ["report_ready"] },
  { id: "ideas_ready", label: "Готова Подборка идей", roles: ["admin"], kinds: ["ideas_ready"] },
  { id: "server", label: "Сбой и восстановление сервера", hint: "мониторинг раз в 5 минут", roles: ["admin"], kinds: ["monitor_fail", "monitor_ok"] },
  { id: "security", label: "Вход закрыт после 5 неверных паролей", roles: ["admin"], kinds: ["login_locked"] },
];

export const eventsFor = (role: Role) => NOTIFY_EVENTS.filter((e) => e.roles.includes(role));

export type NotifyPrefs = Record<string, boolean>;

/** Свои галочки поверх значений по умолчанию (все события роли — в Telegram). */
export function prefsFor(role: Role, stored: NotifyPrefs | null): NotifyPrefs {
  const out: NotifyPrefs = {};
  for (const e of eventsFor(role)) out[e.id] = stored?.[e.id] ?? true;
  return out;
}

/** Слать ли Уведомление этого вида в Telegram. Вид, которого нет в списке, — шлём (важнее не потерять). */
export function wantsTelegram(role: Role, stored: NotifyPrefs | null, kind: string): boolean {
  const e = NOTIFY_EVENTS.find((x) => x.kinds.includes(kind) && x.roles.includes(role));
  if (!e) return true;
  return prefsFor(role, stored)[e.id] ?? true;
}

export function parsePrefs(json: string | null): NotifyPrefs | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" ? (v as NotifyPrefs) : null;
  } catch {
    return null;
  }
}
