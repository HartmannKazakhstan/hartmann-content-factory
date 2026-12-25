// «Мои уведомления» (тикеты 09, 26): какие события человек хочет получать ещё и в Telegram.
// В панели Уведомления приходят всегда. Значения по умолчанию — таблица тикета 09.
import { PLATFORM_NAMES } from "./settings.ts";
import { REPORT_KINDS, reportPath, type ReportKind } from "./report.ts";
import type { Platform, Role } from "./types.ts";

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
  { id: "ideas_error", label: "Подборка идей собрана не полностью", hint: "TikTok или Instagram не ответил", roles: ["admin"], kinds: ["ideas_error"] },
  { id: "note_soon", label: "Скоро событие из Заметки", hint: "«Пора снимать» за N дней и в день события", roles: ["admin", "operator"], kinds: ["note_soon", "note_today"] },
  { id: "claude_cap", label: "Расходы Claude: 80 % и 100 % Потолка", roles: ["admin"], kinds: ["claude_cap_80", "claude_cap_100"] },
  { id: "server", label: "Сбой и восстановление сервера", hint: "мониторинг раз в 5 минут", roles: ["admin"], kinds: ["monitor_fail", "monitor_ok"] },
  { id: "backups", label: "Резервная копия не сделана или не ушла в Telegram", hint: "и итог проверки копий раз в месяц", roles: ["admin"], kinds: ["backup_error", "backup_check_ok", "backup_check_fail"] },
  { id: "security", label: "Вход закрыт после 5 неверных паролей", roles: ["admin"], kinds: ["login_locked"] },
  { id: "new_device", label: "Вход с нового устройства", hint: "кто, браузер, IP", roles: ["admin"], kinds: ["login_new_device"] },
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

// ---------- лента Уведомлений (тикет 32)

/** О чём Уведомление: по этим полям — кнопки действий и «Нужно действие». */
export type NoteRef = { videoId?: number | null; publicationId?: number | null; ref?: string | null };

/** Кнопка под текстом: переход на экран (to) или действие на месте (call — POST в API). */
export type NoteAction = { label: string; to?: string; call?: string; tone?: "p" | "w" };

/** Виды, у которых бывает «Нужно действие» (пока дело не сделано). */
export const NEED_KINDS = ["approval_waiting", "rework", "texts_error", "publish_error", "platform_expiring", "platform_expired", "monitor_fail", "draft_reminder", "backup_error", "backup_check_fail"];

/** ref Уведомления «Готов Отчёт» — «вид:начало периода»; непонятный — просто раздел. */
function reportLink(ref: string | null | undefined): string {
  const [kind, from] = (ref ?? "").split(":");
  return REPORT_KINDS.includes(kind as ReportKind) && /^\d{4}-\d{2}-\d{2}$/.test(from ?? "") ? reportPath(kind as ReportKind, from!) : "/reports";
}

/**
 * Кнопки по виду Уведомления. need — дело ещё не сделано (кнопки «Повторить» и «Подключить» только тогда).
 * Первая кнопка с переходом — она же ссылка в сообщении Telegram.
 */
export function noteActions(kind: string, r: NoteRef, need: boolean): NoteAction[] {
  const card: NoteAction[] = r.videoId ? [{ label: "Карточка Видео", to: `/videos/${r.videoId}` }] : [];
  const platform = r.ref && r.ref in PLATFORM_NAMES ? PLATFORM_NAMES[r.ref as Platform] : null;
  switch (kind) {
    case "approval_waiting":
      return need && r.videoId ? [{ label: "Открыть Одобрение", to: `/approval/${r.videoId}`, tone: "p" }] : card;
    case "rework":
      return need && r.videoId ? [{ label: "Доработать", to: `/videos/${r.videoId}`, tone: "p" }] : card;
    case "draft_reminder":
      return need && r.videoId ? [{ label: "Закончить выбор", to: `/videos/${r.videoId}`, tone: "p" }] : card;
    case "texts_error":
      return need && r.videoId ? [{ label: "Повторить", call: `/videos/${r.videoId}/texts/retry` }, ...card] : card;
    case "publish_error":
      return need && r.publicationId ? [{ label: "Повторить", call: `/publications/${r.publicationId}/retry` }, ...card] : card;
    case "platform_expiring":
    case "platform_expired":
      return need
        ? [{ label: platform ? `Подключить ${platform}` : "Подключить", to: "/settings/platforms", tone: "w" }]
        : [{ label: "Площадки", to: "/settings/platforms" }];
    case "platform_connected":
      return [{ label: "Площадки", to: "/settings/platforms" }];
    case "monitor_fail":
    case "monitor_ok":
      return [{ label: "Блок «Сервер»", to: "/" }];
    case "backup_error":
    case "backup_check_ok":
    case "backup_check_fail":
      return [{ label: "Хранение и копии", to: "/settings/storage", tone: need ? "w" : undefined }];
    case "login_locked":
    case "login_new_device":
      return [{ label: "Журнал действий", to: "/journal" }];
    case "report_ready":
      return [{ label: "Открыть Отчёт", to: reportLink(r.ref) }];
    case "ideas_ready":
      // Последний выпуск пока открывается в Настройках; вкладка «Подборки» — тикет 42.
      return [{ label: "Открыть в панели", to: "/settings/ideas" }];
    case "ideas_error":
      return [{ label: "Подборка идей", to: "/settings/ideas" }];
    case "note_soon":
    case "note_today":
      return r.ref ? [{ label: "Открыть Заметку", to: `/ideas/notes/${r.ref}`, tone: "p" }] : [{ label: "Заметки", to: "/ideas" }];
    case "claude_cap_80":
    case "claude_cap_100":
      return [{ label: "Модели ИИ", to: "/settings/models", tone: kind === "claude_cap_100" ? "w" : undefined }];
    default:
      return card;
  }
}

/** Ссылка для сообщения Telegram: первая кнопка с переходом (когда Уведомление только что создано — дело не сделано). */
export function noteLink(kind: string, r: NoteRef): NoteAction | null {
  const acts = noteActions(kind, r, NEED_KINDS.includes(kind));
  const go = acts.find((a) => a.to);
  const call = acts.find((a) => a.call);
  if (go && call) return { ...go, label: `«${call.label}» — ${go.label === "Карточка Видео" ? "в карточке Видео" : go.label}` };
  return go ?? null;
}

/** Цвет значка в ленте: w — ждёт, r — ошибка, g — готово, b — вышло, d — служебное. */
export function noteTone(kind: string): "w" | "r" | "g" | "b" | "d" {
  if (["approval_waiting", "rework", "platform_expiring", "platform_expired", "draft_reminder", "note_soon", "note_today", "claude_cap_80", "ideas_error"].includes(kind)) return "w";
  if (kind === "claude_cap_100") return "r";
  if (["publish_error", "texts_error", "monitor_fail", "login_locked", "backup_error", "backup_check_fail"].includes(kind)) return "r";
  if (["texts_ready", "approved", "report_ready", "ideas_ready", "backup_check_ok"].includes(kind)) return "g";
  if (["published", "all_published", "platform_connected", "monitor_ok"].includes(kind)) return "b";
  return "d";
}
