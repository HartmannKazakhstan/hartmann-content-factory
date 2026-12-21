// Служба content-worker: планировщик, загрузки на Площадки, ИИ. Пока — только каркас.
import { loadConfig } from "./config.ts";
import { migrate, openDb } from "./db/index.ts";

const config = loadConfig();
const db = openDb(config.databasePath);
migrate(db);
console.log(`content-worker ${config.buildId} запущен`);

const timer = setInterval(() => {
  // Сюда придут задачи из очереди Redis (тикеты 27+).
}, 60_000);

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    clearInterval(timer);
    db.close();
    process.exit(0);
  });
}
