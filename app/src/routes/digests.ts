// Подборка идей (тикет 40): пробный сбор и последний выпуск — только Админы. Собирает работник, не панель.
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../services/context.ts";
import { digestView, enqueueDigest } from "../services/digests.ts";
import { requireAdmin } from "./http.ts";

export function digestRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/api/digests/last", { preHandler: requireAdmin }, async () => digestView(ctx));
  app.post("/api/digests", { preHandler: requireAdmin }, async (req) => {
    enqueueDigest(ctx, req.person!, req.ip);
    return digestView(ctx);
  });
}
