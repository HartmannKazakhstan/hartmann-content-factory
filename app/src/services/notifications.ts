// Уведомления (тикет 32): запись в ленту панели (всегда), Telegram — по галочкам человека; лента по дням,
// «Нужно действие», «Прочитать все». События — таблица тикета 09 + мониторинг (24) + вход (15).
import { NEED_KINDS, noteActions, noteLink, noteTone, parsePrefs, wantsTelegram, type NoteRef } from "../domain/notify.ts";
import type { Role } from "../domain/types.ts";
import { iso, type Ctx } from "./context.ts";

type Who = { id: number; role: Role; telegram_id: number | null; notify_telegram: string | null };

export type Note = {
  kind: string;
  title: string;
  body: string;
  icon?: string;
} & NoteRef;

/** Своя отправка в Telegram (кнопки, ответ на сообщение бота); true — ушло. Без неё — обычное сообщение. */
export type TelegramSender = (who: Who, text: string) => Promise<boolean>;

/**
 * Уведомление людям: строки в ленте пишутся сразу все (до первого ожидания), потом — Telegram тем,
 * кто отметил событие у себя. Ссылка на нужный экран добавляется к сообщению Telegram сама.
 */
export async function deliver(ctx: Ctx, people: Who[], n: Note, send?: TelegramSender): Promise<void> {
  const now = iso(ctx.now());
  const ins = ctx.db.prepare(
    "INSERT INTO notifications (person_id, kind, title, body, created_at, video_id, publication_id, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const rows = people.map((p) => ({
    p,
    id: Number(ins.run(p.id, n.kind, n.title, n.body, now, n.videoId ?? null, n.publicationId ?? null, n.ref ?? null).lastInsertRowid),
  }));
  const link = noteLink(n.kind, n);
  const text = `${n.icon ?? "🔔"} ${n.title}\n${n.body}${link?.to ? `\n${link.label}: ${ctx.config.publicUrl}${link.to}` : ""}`;
  for (const { p, id } of rows) {
    if (!p.telegram_id || !wantsTelegram(p.role, parsePrefs(p.notify_telegram), n.kind)) continue;
    const ok = send ? await send(p, text) : await ctx.telegram.sendMessage(p.telegram_id, text);
    if (ok) ctx.db.prepare("UPDATE notifications SET telegram_at = ? WHERE id = ?").run(iso(ctx.now()), id);
  }
}

// ---------- лента

type Row = {
  id: number;
  kind: string;
  title: string;
  body: string;
  created_at: string;
  read_at: string | null;
  video_id: number | null;
  publication_id: number | null;
  ref: string | null;
  telegram_at: string | null;
};

export type NoteView = {
  id: number;
  kind: string;
  tone: ReturnType<typeof noteTone>;
  title: string;
  body: string;
  at: string;
  unread: boolean;
  need: boolean;
  telegram: boolean;
  authorToo: boolean;
  actions: ReturnType<typeof noteActions>;
};

export type Filter = "all" | "unread" | "need";
const PAGE = 50;

/** Дело по Уведомлению ещё не сделано? Смотрим на то, что сейчас, а не на момент Уведомления. */
function isNeeded(ctx: Ctx, r: Row): boolean {
  if (!NEED_KINDS.includes(r.kind)) return false;
  const video = () =>
    r.video_id ? (ctx.db.prepare("SELECT status FROM videos WHERE id = ?").get(r.video_id) as { status: string } | undefined)?.status : undefined;
  switch (r.kind) {
    case "approval_waiting": return video() === "awaiting_approval";
    case "rework": return video() === "rework";
    case "texts_error": return video() === "texts_error";
    case "draft_reminder": return video() === "draft";
    case "publish_error":
      return r.publication_id
        ? (ctx.db.prepare("SELECT status FROM publications WHERE id = ?").get(r.publication_id) as { status: string } | undefined)?.status === "error"
        : false;
    case "platform_expired":
    case "platform_expiring": {
      const c = ctx.db.prepare("SELECT status, expires_at, warned_for FROM platform_connections WHERE platform = ?").get(r.ref ?? "") as
        | { status: string; expires_at: string | null; warned_for: string | null }
        | undefined;
      if (!c) return false;
      if (c.status !== "connected") return c.status === "expired";
      return r.kind === "platform_expiring" && c.warned_for !== null && c.warned_for === c.expires_at;
    }
    case "monitor_fail":
      return (ctx.db.prepare("SELECT ok FROM monitor_checks WHERE id = ?").get(r.ref ?? "") as { ok: number } | undefined)?.ok === 0;
    // Копия: дело сделано, когда после неё была копия, которая и сделалась, и ушла в Telegram.
    case "backup_error":
      return !ctx.db.prepare("SELECT 1 FROM backups WHERE id > ? AND status = 'ok' AND tg_sent_at IS NOT NULL").get(Number(r.ref) || 0);
    case "backup_check_fail":
      return (ctx.db.prepare("SELECT ok FROM backup_checks ORDER BY id DESC LIMIT 1").get() as { ok: number } | undefined)?.ok === 0;
    default: return false;
  }
}

/** Старые Уведомления (до тикета 32) несли ссылку на панель в тексте — в ленте она лишняя, есть кнопки. */
function cleanBody(ctx: Ctx, body: string): string {
  const host = ctx.config.publicUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return body.replace(new RegExp(`[ \\t]*[^\\n.:]*:\\s*${host}/\\S*`, "g"), "").replace(/\n{2,}/g, "\n").trim();
}

function authorIsOperator(ctx: Ctx, videoId: number | null): boolean {
  if (!videoId) return false;
  const r = ctx.db.prepare("SELECT p.role FROM videos v JOIN people p ON p.id = v.author_id WHERE v.id = ?").get(videoId) as { role: string } | undefined;
  return r?.role === "operator";
}

/** Экраны только для Админа — Оператору кнопок на них не показываем. */
const ADMIN_SCREENS = ["/settings", "/journal", "/approval", "/reports"];

function view(ctx: Ctx, viewer: Role, r: Row, need: boolean): NoteView {
  return {
    id: r.id,
    kind: r.kind,
    tone: noteTone(r.kind),
    title: r.title,
    body: cleanBody(ctx, r.body),
    at: r.created_at,
    unread: r.read_at === null,
    need,
    telegram: r.telegram_at !== null,
    // Админу: ошибка ушла и автору-Оператору (как «· автору тоже» в образце).
    authorToo: viewer === "admin" && ["publish_error", "texts_error"].includes(r.kind) && authorIsOperator(ctx, r.video_id),
    actions: noteActions(r.kind, { videoId: r.video_id, publicationId: r.publication_id, ref: r.ref }, need)
      .filter((a) => viewer === "admin" || !ADMIN_SCREENS.some((x) => a.to?.startsWith(x))),
  };
}

/** Лента человека: свежие сверху, страницами по 50 (before — id последнего показанного). */
export function listNotifications(ctx: Ctx, who: { id: number; role: Role }, filter: Filter = "all", before?: number) {
  const where = ["person_id = ?"];
  const args: (number | string)[] = [who.id];
  if (before) { where.push("id < ?"); args.push(before); }
  if (filter === "unread") where.push("read_at IS NULL");
  if (filter === "need") {
    where.push(`kind IN (${NEED_KINDS.map(() => "?").join(", ")})`);
    args.push(...NEED_KINDS);
  }
  // «Нужно действие» считается по текущему положению дел, поэтому для него читаем больше и отбираем здесь.
  const limit = filter === "need" ? 1000 : PAGE + 1;
  const rows = (ctx.db
    .prepare(`SELECT * FROM notifications WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`)
    .all(...args, limit) as Row[])
    .map((r) => ({ r, need: isNeeded(ctx, r) }))
    .filter((x) => filter !== "need" || x.need);
  const items = rows.slice(0, PAGE).map((x) => view(ctx, who.role, x.r, x.need));
  return { items, more: rows.length > PAGE, unread: unreadCount(ctx, who.id) };
}

export function unreadCount(ctx: Ctx, personId: number): number {
  return (ctx.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE person_id = ? AND read_at IS NULL").get(personId) as { n: number }).n;
}

/** Прочитать одно (своё). Чужое и уже прочитанное — без изменений. */
export function markRead(ctx: Ctx, personId: number, id: number): number {
  ctx.db.prepare("UPDATE notifications SET read_at = ? WHERE id = ? AND person_id = ? AND read_at IS NULL").run(iso(ctx.now()), id, personId);
  return unreadCount(ctx, personId);
}

export function markAllRead(ctx: Ctx, personId: number): number {
  ctx.db.prepare("UPDATE notifications SET read_at = ? WHERE person_id = ? AND read_at IS NULL").run(iso(ctx.now()), personId);
  return 0;
}
