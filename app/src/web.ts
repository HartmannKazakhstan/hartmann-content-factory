// Служба content-web: панель (API + статика) и бот (код входа, Приглашения, сброс пароля).
import { loadConfig } from "./config.ts";
import { migrate, openDb } from "./db/index.ts";
import { buildServer, createCtx } from "./server.ts";
import { BotPoller } from "./services/bot.ts";
import { ensureSetupCode } from "./services/setup.ts";

const config = loadConfig();
const db = openDb(config.databasePath);
const applied = migrate(db);
const ctx = createCtx(config, db);
const bot = new BotPoller(ctx);
ctx.onBotTokenChanged = () => bot.reload();

const app = await buildServer(config, db, ctx);
if (applied.length) app.log.info({ applied }, "миграции применены");
const setupFile = ensureSetupCode(ctx);
if (setupFile) app.log.warn(`Первый Админ ещё не создан: откройте /setup, код установки — в файле ${setupFile}`);
if (config.telegramFake) app.log.warn("TELEGRAM_FAKE=1: настоящий Telegram не используется, сообщения бота — на /dev/telegram");

await app.listen({ port: config.port, host: config.host });
bot.start();

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, async () => {
    bot.stop();
    await app.close();
    db.close();
    process.exit(0);
  });
}
