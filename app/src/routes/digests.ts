// Подборка идей (тикеты 40, 41): последний выпуск, «Собрать сейчас» и «Ещё идеи» — только Админы. Собирает работник, не панель.
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../services/context.ts";
import { digestView, enqueueDigest } from "../services/digests.ts";
import { moreIdeas } from "../services/digest-scenarios.ts";
import { requireAdmin } from "./http.ts";

export function digestRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/api/digests/last", { preHandler: requireAdmin }, async () => digestView(ctx));
  app.post("/api/digests", { preHandler: requireAdmin }, async (req) => {
    enqueueDigest(ctx, req.person!, req.ip);
    return digestView(ctx);
  });
  app.post("/api/digests/:id/more", { preHandler: requireAdmin }, async (req) => {
    moreIdeas(ctx, req.person!, Number((req.params as { id: string }).id), req.ip);
    return digestView(ctx);
  });
}
