// Лента Уведомлений (тикет 32): каждый видит только свои.
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../services/context.ts";
import { listNotifications, markAllRead, markRead, type Filter } from "../services/notifications.ts";
import { requireAuth } from "./http.ts";

const FILTERS: Filter[] = ["all", "unread", "need"];

export function notificationRoutes(app: FastifyInstance, ctx: Ctx) {
  // Имя бота для блока «Присылать в Telegram» — спрашиваем у Telegram не чаще раза в 10 минут.
  let bot: { at: number; username: string | null } | null = null;
  const botUsername = async () => {
    if (!bot || Date.now() - bot.at > 10 * 60_000) {
      const me = await ctx.telegram.getMe();
      bot = { at: Date.now(), username: me.ok ? me.username : null };
    }
    return bot.username;
  };

  app.get("/api/notifications", { preHandler: requireAuth }, async (req) => {
    const q = (req.query ?? {}) as { filter?: string; before?: string };
    const filter = FILTERS.includes(q.filter as Filter) ? (q.filter as Filter) : "all";
    const before = Number(q.before) > 0 ? Number(q.before) : undefined;
    return { ...listNotifications(ctx, req.person!, filter, before), botUsername: await botUsername() };
  });

  app.post("/api/notifications/:id/read", { preHandler: requireAuth }, async (req) =>
    ({ unread: markRead(ctx, req.person!.id, Number((req.params as { id: string }).id)) }));

  app.post("/api/notifications/read-all", { preHandler: requireAuth }, async (req) => ({ unread: markAllRead(ctx, req.person!.id) }));
}
