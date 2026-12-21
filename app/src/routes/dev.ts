// Только при TELEGRAM_FAKE=1 (проверка на ПК): сообщения бота и «открыть ссылку бота» без настоящего Telegram.
import type { FastifyInstance } from "fastify";
import { handleUpdate } from "../services/bot.ts";
import type { Ctx } from "../services/context.ts";
import type { FakeTelegram } from "../services/telegram.ts";
import { str } from "./http.ts";

export function devRoutes(app: FastifyInstance, ctx: Ctx, fake: FakeTelegram) {
  app.get("/api/dev/telegram", async () => ({ username: fake.username, messages: [...fake.outbox].reverse() }));

  app.post("/api/dev/telegram/send", async (req) => {
    const b = req.body as any;
    const from = { id: Number(b?.fromId) || 1001, first_name: str(b?.firstName) || "Тест" };
    await handleUpdate(ctx, fake.makeUpdate(from, str(b?.text) || "/start"));
    return { ok: true };
  });
}
