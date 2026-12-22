// Календарь выхода и перенос Публикаций (тикет 31).
import type { FastifyInstance } from "fastify";
import { calendarWeek } from "../services/calendar.ts";
import type { Ctx } from "../services/context.ts";
import { moveOptions, moveToTime } from "../services/publications.ts";
import { requireAuth } from "./http.ts";

export function calendarRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/api/calendar", { preHandler: requireAuth }, async (req) => {
    const week = (req.query as { week?: string } | undefined)?.week;
    return calendarWeek(ctx, req.person!, typeof week === "string" ? week : undefined);
  });
  app.get("/api/publications/:id/move", { preHandler: requireAuth }, async (req) =>
    moveOptions(ctx, req.person!, Number((req.params as { id: string }).id)));
  app.post("/api/publications/:id/move", { preHandler: requireAuth }, async (req) => {
    const p = moveToTime(ctx, req.person!, Number((req.params as { id: string }).id), (req.body as { at?: unknown } | undefined)?.at, req.ip);
    return { ok: true, id: p.id, at: p.scheduled_at };
  });
}
