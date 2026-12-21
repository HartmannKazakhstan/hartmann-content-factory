// Журнал действий: кто и когда вошёл, поменял людей, ключи и т. д. Видят только Админы, хранится 1 год.
import { auditCutoff } from "../domain/auth.ts";
import { iso, type Actor, type Ctx } from "./context.ts";

export type AuditEntry = { id: number; at: string; actorName: string; action: string; summary: string; ip: string };

export function audit(ctx: Ctx, actor: Actor, action: string, summary: string): void {
  ctx.db
    .prepare("INSERT INTO audit_log (at, actor_id, actor_name, action, summary, ip) VALUES (?, ?, ?, ?, ?, ?)")
    .run(iso(ctx.now()), actor.id, actor.name, action, summary, actor.ip ?? "");
}

export function listAudit(ctx: Ctx, opts: { q?: string; beforeId?: number; limit?: number } = {}): AuditEntry[] {
  const limit = Math.min(opts.limit ?? 100, 500);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (opts.beforeId) {
    where.push("id < ?");
    args.push(opts.beforeId);
  }
  if (opts.q?.trim()) {
    where.push("(actor_name LIKE ? OR summary LIKE ? OR action LIKE ?)");
    const like = `%${opts.q.trim()}%`;
    args.push(like, like, like);
  }
  const sql = `SELECT id, at, actor_name AS actorName, action, summary, ip FROM audit_log
    ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT ?`;
  return ctx.db.prepare(sql).all(...args, limit) as AuditEntry[];
}

/** Убирает записи старше года и отжившие служебные записи входа. Вызывает «работник» раз в час. */
export function cleanupOld(ctx: Ctx): { audit: number } {
  const now = ctx.now();
  const r = ctx.db.prepare("DELETE FROM audit_log WHERE at < ?").run(iso(auditCutoff(now)));
  const day = iso(new Date(now.getTime() - 24 * 3600_000));
  ctx.db.prepare("DELETE FROM login_challenges WHERE expires_at < ?").run(day);
  ctx.db.prepare("DELETE FROM link_tokens WHERE expires_at < ? AND kind != 'invite'").run(day);
  const month = iso(new Date(now.getTime() - 30 * 24 * 3600_000));
  ctx.db.prepare("DELETE FROM sessions WHERE expires_at < ? OR (ended_at IS NOT NULL AND ended_at < ?)").run(month, month);
  return { audit: Number(r.changes) };
}
