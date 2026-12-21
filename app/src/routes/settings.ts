// Настройки (тикет 26): разделы — только Админ; «Мои уведомления» — каждый для себя.
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../services/context.ts";
import { activePeople } from "../services/people.ts";
import { diskInfo, getSettings, notifyPrefsView, saveNotifyPrefs, saveSettings } from "../services/settings.ts";
import { requireAdmin, requireAuth } from "./http.ts";

export function settingsRoutes(app: FastifyInstance, ctx: Ctx) {
  const extras = () => ({
    admins: activePeople(ctx).filter((p) => p.role === "admin").map((p) => ({ id: p.id, name: p.display_name, telegramLinked: p.telegram_id !== null })),
    disk: diskInfo(ctx),
  });

  app.get("/api/settings", { preHandler: requireAdmin }, async () => ({ settings: getSettings(ctx), ...extras() }));

  app.post("/api/settings", { preHandler: requireAdmin }, async (req) => {
    const r = saveSettings(ctx, req.person!, (req.body as any)?.settings, req.ip);
    return { ...r, ...extras() };
  });

  app.get("/api/me/notify", { preHandler: requireAuth }, async (req) => notifyPrefsView(req.person!));

  app.post("/api/me/notify", { preHandler: requireAuth }, async (req) =>
    saveNotifyPrefs(ctx, req.person!, (req.body as any)?.prefs, req.ip));
}
