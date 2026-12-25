// Вкладка «Наши хиты» (тикет 47): только Админы. Статус Сценария — общий адрес /api/scenarios/:id/status (routes/notes.ts).
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../services/context.ts";
import { hitView, listHits, moreHitScenarios } from "../services/hit-scenarios.ts";
import { requireAdmin } from "./http.ts";

const idOf = (req: { params: unknown }) => Number((req.params as { videoId: string }).videoId);

export function hitRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/api/hits", { preHandler: requireAdmin }, async () => listHits(ctx));
  app.get("/api/hits/:videoId", { preHandler: requireAdmin }, async (req) => hitView(ctx, idOf(req)));
  app.post("/api/hits/:videoId/more", { preHandler: requireAdmin }, async (req) => {
    moreHitScenarios(ctx, req.person!, idOf(req), (req.body as { hitId?: unknown } | null)?.hitId, req.ip);
    return hitView(ctx, idOf(req));
  });
}
