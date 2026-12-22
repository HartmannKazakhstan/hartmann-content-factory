// Площадки и Публикации (тикет 30): подключение (только Админ), адреса возврата OAuth, подписанные ссылки на файл,
// «Повторить», «Отменить», правка текста вышедшей Публикации.
import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import { PLATFORMS, type Platform } from "../domain/types.ts";
import type { Ctx } from "../services/context.ts";
import { UserError, resolveSession } from "../services/people.ts";
import { connectBuffer, connectTelegram, connectionsView, disconnect, finishConnect, startConnect } from "../services/platforms.ts";
import { cancelPublication, deletePublished, mediaFile, retryPublication, updatePublishedText } from "../services/publications.ts";
import { videoView } from "../services/videos.ts";
import { SESSION_COOKIE, meta, requireAdmin, requireAuth, str } from "./http.ts";

const platformOf = (v: unknown): Platform => {
  if (!PLATFORMS.includes(v as Platform)) throw new UserError("Такой Площадки нет");
  return v as Platform;
};

export function platformRoutes(app: FastifyInstance, ctx: Ctx) {
  // ---------- подключение
  app.get("/api/platforms", { preHandler: requireAdmin }, async () => ({ connections: connectionsView(ctx), fake: ctx.config.platformsFake }));

  app.post("/api/platforms/:platform/connect", { preHandler: requireAdmin }, async (req) => {
    const p = platformOf((req.params as any).platform);
    const body = (req.body ?? {}) as any;
    if (p === "telegram") {
      await connectTelegram(ctx, req.person!, str(body.channel), req.ip);
      return { done: true, connections: connectionsView(ctx) };
    }
    if (p === "tiktok") {
      const r = await connectBuffer(ctx, req.person!, str(body.channelId), req.ip);
      return { ...r, done: !r.choose, connections: connectionsView(ctx) };
    }
    const r = await startConnect(ctx, req.person!, p, req.ip);
    return { ...r, connections: connectionsView(ctx) };
  });

  app.post("/api/platforms/:platform/disconnect", { preHandler: requireAdmin }, async (req) => {
    disconnect(ctx, req.person!, platformOf((req.params as any).platform), req.ip);
    return { connections: connectionsView(ctx) };
  });

  // Адрес возврата после входа на Площадке. Код из адреса nginx не пишет в журнал (deploy/server/nginx-content-factory.conf).
  app.get("/oauth/:provider/callback", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    const person = token ? resolveSession(ctx, token, meta(req))?.person ?? null : null;
    const to = await finishConnect(ctx, person, String((req.params as any).provider), req.query as Record<string, string>, req.ip);
    return reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer").redirect(to);
  });

  // Threads требует адреса «удаление приложения» и «удаление данных» (тикет 08): данных о посторонних людях мы не храним.
  for (const kind of ["uninstall", "delete"] as const) {
    app.all(`/oauth/threads/${kind}`, async () =>
      kind === "delete" ? { url: `${ctx.config.publicUrl}/privacy`, confirmation_code: `cf-${Date.now()}` } : { ok: true });
  }

  // ---------- подписанная ссылка на файл Видео (24 ч): её забирают Instagram, Threads, Buffer, Facebook
  app.get("/media/:token/video.mp4", async (req, reply) => {
    const f = mediaFile(ctx, String((req.params as any).token));
    if (!f) return reply.code(404).send({ error: "not_found" });
    const size = fs.statSync(f.path).size;
    reply.header("content-type", f.container.toLowerCase().includes("mov") && !f.path.endsWith(".mp4") ? "video/quicktime" : "video/mp4")
      .header("accept-ranges", "bytes").header("cache-control", "private, no-store");
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
      let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start >= size || start > end) return reply.code(416).header("content-range", `bytes */${size}`).send();
      return reply.code(206).header("content-range", `bytes ${start}-${end}/${size}`).header("content-length", String(end - start + 1))
        .send(fs.createReadStream(f.path, { start, end }));
    }
    return reply.header("content-length", String(size)).send(fs.createReadStream(f.path));
  });

  // ---------- действия с Публикацией (ответ — карточка Видео)
  const pubId = (req: any) => Number(req.params.id);
  const cardOf = (req: any) => {
    const row = ctx.db.prepare("SELECT video_id FROM publications WHERE id = ?").get(pubId(req)) as { video_id: number } | undefined;
    return row ? videoView(ctx, req.person!, row.video_id) : { ok: true };
  };
  app.post("/api/publications/:id/retry", { preHandler: requireAuth }, async (req) => {
    retryPublication(ctx, req.person!, pubId(req), req.ip);
    return cardOf(req);
  });
  app.post("/api/publications/:id/cancel", { preHandler: requireAuth }, async (req) => {
    await cancelPublication(ctx, req.person!, pubId(req), req.ip);
    return cardOf(req);
  });
  app.post("/api/publications/:id/delete", { preHandler: requireAuth }, async (req) => {
    await deletePublished(ctx, req.person!, pubId(req), req.ip);
    return cardOf(req);
  });
  app.post("/api/publications/:id/text", { preHandler: requireAuth }, async (req) => {
    await updatePublishedText(ctx, req.person!, pubId(req), req.body ?? {}, req.ip);
    return cardOf(req);
  });
}
