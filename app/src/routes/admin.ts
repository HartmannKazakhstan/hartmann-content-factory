// Только Админ: люди и Приглашения, Ключи, Журнал действий.
import type { FastifyInstance } from "fastify";
import { listAudit } from "../services/audit.ts";
import type { Ctx } from "../services/context.ts";
import { checkGroup, listKeys, saveKey } from "../services/keys.ts";
import { monitorView } from "../services/monitor.ts";
import {
  UserError,
  activePeople,
  cancelInvitation,
  createInvitation,
  deletePerson,
  endPersonSessions,
  forceReset,
  listInvitations,
  setPublishMode,
} from "../services/people.ts";
import { iso } from "../services/context.ts";
import { requireAdmin, str } from "./http.ts";

export function adminRoutes(app: FastifyInstance, ctx: Ctx) {
  const opts = { preHandler: requireAdmin };
  const id = (req: { params: unknown }) => Number((req.params as { id: string }).id);

  // ---- люди
  app.get("/api/people", opts, async (req) => {
    const now = iso(ctx.now());
    const active = ctx.db
      .prepare("SELECT person_id, COUNT(*) AS n FROM sessions WHERE ended_at IS NULL AND expires_at > ? GROUP BY person_id")
      .all(now) as { person_id: number; n: number }[];
    const sessions = new Map(active.map((r) => [r.person_id, r.n]));
    return {
      people: activePeople(ctx).map((p) => ({
        id: p.id,
        name: p.display_name,
        role: p.role,
        login: p.login,
        hasPassword: !!p.password_hash,
        telegramLinked: p.telegram_id !== null,
        publishMode: p.publish_mode,
        lastLoginAt: p.last_login_at,
        activeSessions: sessions.get(p.id) ?? 0,
        isMe: p.id === req.person!.id,
      })),
      invitations: listInvitations(ctx),
    };
  });

  app.post("/api/invitations", opts, async (req) => {
    const role = str((req.body as any)?.role) === "admin" ? "admin" : "operator";
    return createInvitation(ctx, req.person!, role, req.ip);
  });

  app.post("/api/invitations/:id/cancel", opts, async (req) => {
    cancelInvitation(ctx, req.person!, id(req), req.ip);
    return { ok: true };
  });

  app.post("/api/people/:id/reset-password", opts, async (req) => forceReset(ctx, req.person!, id(req), req.ip));

  app.post("/api/people/:id/delete", opts, async (req) => {
    deletePerson(ctx, req.person!, id(req), req.ip);
    return { ok: true };
  });

  app.post("/api/people/:id/end-sessions", opts, async (req) => ({ ended: endPersonSessions(ctx, req.person!, id(req), req.ip) }));

  app.post("/api/people/:id/publish-mode", opts, async (req) => {
    const mode = str((req.body as any)?.mode);
    if (mode !== "immediate" && mode !== "after_approval") throw new UserError("Неизвестный Режим публикации");
    setPublishMode(ctx, req.person!, id(req), mode, req.ip);
    return { ok: true };
  });

  // ---- Ключи: значений в ответах нет никогда
  app.get("/api/keys", opts, async () => listKeys(ctx));

  app.post("/api/keys/:name", opts, async (req) => {
    const name = (req.params as { name: string }).name;
    const check = await saveKey(ctx, req.person!, name, str((req.body as any)?.value), req.ip);
    return { ok: true, check };
  });

  app.post("/api/keys/check/:group", opts, async (req) =>
    checkGroup(ctx, req.person!, (req.params as { group: string }).group, req.ip),
  );

  // ---- Состояние сервера (мониторинг, тикет 24)
  app.get("/api/monitor", opts, async () => monitorView(ctx));

  // ---- Журнал действий
  app.get("/api/journal", opts, async (req) => {
    const q = req.query as { q?: string; before?: string };
    return listAudit(ctx, { q: q.q, beforeId: q.before ? Number(q.before) : undefined, limit: 100 });
  });
}
