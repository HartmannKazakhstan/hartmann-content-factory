// Идеи → Подборки и «Все идеи» (тикеты 40-42): выпуски, архив, обложки, «Собрать сейчас» и «Ещё идеи» — только Админы. Собирает работник, не панель.
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../services/context.ts";
import { digestArchive, digestView, enqueueDigest } from "../services/digests.ts";
import { moreIdeas } from "../services/digest-scenarios.ts";
import { readCover } from "../services/digest-text.ts";
import { listIdeas } from "../services/ideas.ts";
import { UserError } from "../services/people.ts";
import { requireAdmin } from "./http.ts";

const idOf = (req: { params: unknown }) => Number((req.params as { id: string }).id);

export function digestRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/api/scenarios", { preHandler: requireAdmin }, async (req) => listIdeas(ctx, req.query as Record<string, string | undefined>));
  app.get("/api/digests", { preHandler: requireAdmin }, async () => digestArchive(ctx));
  app.get("/api/digests/:id", { preHandler: requireAdmin }, async (req) => digestView(ctx, idOf(req)));
  app.get("/api/digests/covers/:id", { preHandler: requireAdmin }, async (req, reply) => {
    const c = readCover(ctx, idOf(req));
    if (!c) throw new UserError("Обложки нет", "not_found", 404);
    reply.header("content-type", c.mime).header("x-content-type-options", "nosniff").header("cache-control", "private, max-age=604800");
    return reply.send(c.bytes);
  });
  app.get("/api/digests/last", { preHandler: requireAdmin }, async () => digestView(ctx));
  app.post("/api/digests", { preHandler: requireAdmin }, async (req) => {
    enqueueDigest(ctx, req.person!, req.ip);
    return digestView(ctx);
  });
  app.post("/api/digests/:id/more", { preHandler: requireAdmin }, async (req) => {
    moreIdeas(ctx, req.person!, idOf(req), req.ip);
    return digestView(ctx, idOf(req));
  });
}
