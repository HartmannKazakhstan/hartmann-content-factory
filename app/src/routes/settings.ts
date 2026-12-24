// Настройки (тикет 26): разделы — только Админ; «Мои уведомления» — каждый для себя.
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../services/context.ts";
import { activePeople } from "../services/people.ts";
import { claudeView } from "../services/claude-usage.ts";
import { backupView, checkBackups, makeBackup } from "../services/backup.ts";
import { diskInfo, getSettings, notifyPrefsView, saveNotifyPrefs, saveSettings } from "../services/settings.ts";
import { statsView } from "../services/stats.ts";
import { requireAdmin, requireAuth } from "./http.ts";

export function settingsRoutes(app: FastifyInstance, ctx: Ctx) {
  const extras = () => ({
    admins: activePeople(ctx).filter((p) => p.role === "admin").map((p) => ({ id: p.id, name: p.display_name, telegramLinked: p.telegram_id !== null })),
    disk: diskInfo(ctx),
    backup: backupView(ctx),
    claude: claudeView(ctx),
    stats: statsView(ctx),
  });

  app.get("/api/settings", { preHandler: requireAdmin }, async () => ({ settings: getSettings(ctx), ...extras() }));

  app.post("/api/settings", { preHandler: requireAdmin }, async (req) => {
    const r = saveSettings(ctx, req.person!, (req.body as any)?.settings, req.ip);
    return { ...r, ...extras() };
  });

  // Резервные копии (тикет 33): «Сделать сейчас» и проверка — только Админ.
  app.post("/api/backups/now", { preHandler: requireAdmin }, async (req) => {
    const r = await makeBackup(ctx, "manual", req.person!, req.ip);
    return { result: r, backup: backupView(ctx) };
  });
  app.post("/api/backups/check", { preHandler: requireAdmin }, async (req) => {
    const r = await checkBackups(ctx, req.person!, req.ip);
    return { result: r, backup: backupView(ctx) };
  });

  app.get("/api/me/notify", { preHandler: requireAuth }, async (req) => notifyPrefsView(req.person!));

  app.post("/api/me/notify", { preHandler: requireAuth }, async (req) =>
    saveNotifyPrefs(ctx, req.person!, (req.body as any)?.prefs, req.ip));
}
