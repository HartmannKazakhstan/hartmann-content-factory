// Раздел «Отчёты» (тикет 38): только Админы. Просмотр ничего не пишет и ИИ не вызывает.
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../services/context.ts";
import { reportArchive, reportView } from "../services/reports.ts";
import { requireAdmin } from "./http.ts";

export function reportRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/api/reports", { preHandler: requireAdmin }, async (req) => {
    const q = (req.query ?? {}) as { kind?: string; from?: string };
    return reportView(ctx, q.kind ?? "daily", q.from);
  });
  app.get("/api/reports/archive", { preHandler: requireAdmin }, async (req) => {
    const q = (req.query ?? {}) as { kind?: string; before?: string };
    return reportArchive(ctx, q.kind, Number(q.before) > 0 ? Number(q.before) : undefined);
  });
}
