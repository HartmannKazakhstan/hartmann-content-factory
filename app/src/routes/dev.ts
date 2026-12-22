// Только при TELEGRAM_FAKE=1 (проверка на ПК): сообщения бота и «открыть ссылку бота» без настоящего Telegram.
import type { FastifyInstance } from "fastify";
import { handleUpdate } from "../services/bot.ts";
import type { Ctx } from "../services/context.ts";
import type { FakeTelegram } from "../services/telegram.ts";
import { str } from "./http.ts";

export function devRoutes(app: FastifyInstance, ctx: Ctx, fake: FakeTelegram) {
  app.get("/api/dev/telegram", async () => ({ username: fake.username, messages: [...fake.outbox].reverse().map(({ document, ...m }) =>
    document ? { ...m, text: `📎 ${document.name} (${document.bytes.length} байт)\n${m.text}` } : m) }));

  app.post("/api/dev/telegram/send", async (req) => {
    const b = req.body as any;
    const from = { id: Number(b?.fromId) || 1001, first_name: str(b?.firstName) || "Тест" };
    await handleUpdate(ctx, fake.makeUpdate(from, str(b?.text) || "/start"));
    return { ok: true };
  });

  // Приём Видео (тикет 27): «прислать файл» с диска этого ПК и «нажать кнопку» под сообщением бота.
  app.post("/api/dev/telegram/file", async (req) => {
    const b = req.body as any;
    const from = { id: Number(b?.fromId) || 1001, first_name: str(b?.firstName) || "Тест" };
    const p = str(b?.path);
    const size = (await import("node:fs")).statSync(p).size;
    const name = p.split(/[\\/]/).pop()!;
    await handleUpdate(ctx, fake.makeFileUpdate(from, { id: `dev-${Date.now()}`, name, size, path: p }, str(b?.caption) || undefined, Number(b?.replyTo) || undefined));
    return { ok: true };
  });

  app.post("/api/dev/telegram/press", async (req) => {
    const b = req.body as any;
    const from = { id: Number(b?.fromId) || 1001, first_name: str(b?.firstName) || "Тест" };
    await handleUpdate(ctx, fake.makeCallback(from, Number(b?.messageId), str(b?.data)));
    return { ok: true };
  });
}
