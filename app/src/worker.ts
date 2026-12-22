// Служба content-worker: планировщик, загрузки на Площадки, ИИ. Пока — чистка Журнала и мониторинг сервера.
import { loadConfig } from "./config.ts";
import { migrate, openDb } from "./db/index.ts";
import { createCtx } from "./services/create-ctx.ts";
import { cleanupOld } from "./services/audit.ts";
import { enqueueOrphans, resetStaleJobs, runNextTextJob } from "./services/texts.ts";
import { recordChecks, runChecks, systemProbe, workerChecks } from "./services/monitor.ts";

const config = loadConfig();
const db = openDb(config.databasePath);
migrate(db);
const ctx = createCtx(config, db);
console.log(`content-worker ${config.buildId} запущен`);

const hourly = () => {
  try {
    const r = cleanupOld(ctx);
    if (r.audit) console.log(`Журнал действий: удалено записей старше года — ${r.audit}`);
  } catch (e) {
    console.error("чистка не удалась", e);
  }
};
hourly();
const timers = [setInterval(hourly, 3600_000)];

// Тексты публикации (тикет 28): очередь text_jobs в базе, по одной задаче за раз.
const stale = resetStaleJobs(ctx);
if (stale) console.log(`тексты: возвращено в очередь задач после перезапуска — ${stale}`);
const orphans = enqueueOrphans(ctx);
if (orphans) console.log(`тексты: поставлено в очередь Видео, ждавших текстов, — ${orphans}`);
let textsBusy = false;
const texts = async () => {
  if (textsBusy) return;
  textsBusy = true;
  try {
    while (await runNextTextJob(ctx)) {
      /* следующая задача */
    }
  } catch (e) {
    console.error("тексты: сбой очереди", e);
  } finally {
    textsBusy = false;
  }
};
timers.push(setInterval(texts, 3000));

// Мониторинг (тикет 24): раз в 5 мин; сбой подтверждается повторной проверкой через 30 с.
if (config.monitor) {
  const probe = systemProbe();
  let running = false;
  const monitor = async () => {
    if (running) return;
    running = true;
    try {
      ctx.secrets.reload(); // токен бота и api_id могли ввести в панели после запуска работника
      const results = await runChecks(() => workerChecks(ctx, probe), 30_000);
      const { alerts } = await recordChecks(ctx, results);
      if (alerts.length) console.log(`мониторинг: ${alerts.join(", ")}`);
    } catch (e) {
      console.error("мониторинг: проверка не удалась", e);
    } finally {
      running = false;
    }
  };
  timers.push(setTimeout(monitor, 60_000), setInterval(monitor, 5 * 60_000));
}

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    timers.forEach((t) => clearInterval(t));
    db.close();
    process.exit(0);
  });
}
