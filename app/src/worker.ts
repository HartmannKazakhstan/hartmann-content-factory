// Служба content-worker: планировщик, загрузки на Площадки, ИИ. Пока — чистка Журнала и старых входов.
import { loadConfig } from "./config.ts";
import { migrate, openDb } from "./db/index.ts";
import { createCtx } from "./services/create-ctx.ts";
import { cleanupOld } from "./services/audit.ts";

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
// Сюда придут задачи из очереди Redis (тикеты 27+).
const timer = setInterval(hourly, 3600_000);

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    clearInterval(timer);
    db.close();
    process.exit(0);
  });
}
