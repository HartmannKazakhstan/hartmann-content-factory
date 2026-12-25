import fs from "node:fs";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import type { Config } from "./config.ts";
import { schemaVersion, type Db } from "./db/index.ts";
import { adminRoutes } from "./routes/admin.ts";
import { authRoutes } from "./routes/auth.ts";
import { devRoutes } from "./routes/dev.ts";
import { installHttp } from "./routes/http.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { platformRoutes } from "./routes/platforms.ts";
import { calendarRoutes } from "./routes/calendar.ts";
import { notificationRoutes } from "./routes/notifications.ts";
import { noteRoutes } from "./routes/notes.ts";
import { hitRoutes } from "./routes/hits.ts";
import { reportRoutes } from "./routes/reports.ts";
import { digestRoutes } from "./routes/digests.ts";
import { videoRoutes } from "./routes/videos.ts";
import { legalPage } from "./legal.ts";
import type { Ctx } from "./services/context.ts";
import { createCtx } from "./services/create-ctx.ts";
import { FakeTelegram } from "./services/telegram.ts";

export { createCtx };

export async function buildServer(config: Config, db: Db, ctxIn?: Ctx): Promise<FastifyInstance> {
  const app = Fastify({
    logger: process.env.NODE_ENV === "test" ? false : { level: "info" },
    // За nginx на этом же сервере: адрес человека берём из X-Forwarded-For.
    trustProxy: "127.0.0.1",
    bodyLimit: 64 * 1024,
  });
  const ctx = ctxIn ?? createCtx(config, db);

  // Проверка живости: её дергает скрипт обновления сервера после перезапуска.
  app.get("/api/health", async () => ({
    ok: true,
    build: config.buildId,
    schema: schemaVersion(db),
  }));

  // Страницы для Google, Meta и TikTok (тикет 08): открыты без входа.
  for (const page of ["privacy", "terms"] as const) {
    app.get(`/${page}`, async (_req, reply) =>
      reply.type("text/html; charset=utf-8").header("cache-control", "public, max-age=3600").send(legalPage(page, config)));
  }

  installHttp(app, ctx);
  authRoutes(app, ctx);
  adminRoutes(app, ctx);
  settingsRoutes(app, ctx);
  await videoRoutes(app, ctx);
  platformRoutes(app, ctx);
  calendarRoutes(app, ctx);
  notificationRoutes(app, ctx);
  noteRoutes(app, ctx);
  reportRoutes(app, ctx);
  hitRoutes(app, ctx);
  digestRoutes(app, ctx);
  if (config.telegramFake && ctx.telegram instanceof FakeTelegram) devRoutes(app, ctx, ctx.telegram);

  // Статика панели (на сервере её позже будет отдавать nginx — тикет 24).
  if (fs.existsSync(config.publicDir)) {
    await app.register(fastifyStatic, { root: config.publicDir });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.code(404).send({ error: "not_found" });
      return reply.sendFile("index.html");
    });
  }
  return app;
}
