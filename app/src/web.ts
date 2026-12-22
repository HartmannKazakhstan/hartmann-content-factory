// Служба content-web: панель (API + статика) и бот (код входа, Приглашения, сброс пароля).
import { loadConfig } from "./config.ts";
import { migrate, openDb } from "./db/index.ts";
import { buildServer, createCtx } from "./server.ts";
import { BotPoller } from "./services/bot.ts";
import { ensureSetupCode } from "./services/setup.ts";
import { sendDraftReminders } from "./services/intake-bot.ts";
import { cleanupUploads } from "./services/uploads.ts";
import { recordChecks, runChecks, systemProbe, webChecks } from "./services/monitor.ts";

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

// Приём Видео (тикет 27): напоминание о незаконченном выборе — раз в минуту; недокачанные загрузки — раз в час.
const reminders = setInterval(() => {
  sendDraftReminders(ctx).catch((e) => app.log.error(e, "напоминания о Черновиках не отправлены"));
}, 60_000);
const uploadsCleanup = () => {
  try {
    const n = cleanupUploads(ctx);
    if (n) app.log.info(`загрузки: удалено недокачанных и старых файлов — ${n}`);
  } catch (e) {
    app.log.error(e, "чистка загрузок не удалась");
  }
};
uploadsCleanup();
const uploadsTimer = setInterval(uploadsCleanup, 3600_000);

// Мониторинг (тикет 24): работник проверяет всё остальное, а веб раз в минуту — жив ли сам работник.
let watchWorker: NodeJS.Timeout | undefined;
if (config.monitor) {
  const probe = systemProbe();
  let running = false;
  watchWorker = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await recordChecks(ctx, await runChecks(() => webChecks(ctx, probe), 30_000));
    } catch (e) {
      app.log.error(e, "мониторинг: проверка работника не удалась");
    } finally {
      running = false;
    }
  }, 60_000);
}

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, async () => {
    clearInterval(watchWorker);
    clearInterval(reminders);
    clearInterval(uploadsTimer);
    bot.stop();
    await app.close();
    db.close();
    process.exit(0);
  });
}
