// Служба content-web: панель (API + статика), позже — бот.
import { loadConfig } from "./config.ts";
import { migrate, openDb } from "./db/index.ts";
import { buildServer } from "./server.ts";

const config = loadConfig();
const db = openDb(config.databasePath);
const applied = migrate(db);
const app = await buildServer(config, db);
if (applied.length) app.log.info({ applied }, "миграции применены");

await app.listen({ port: config.port, host: config.host });

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, async () => {
    await app.close();
    db.close();
    process.exit(0);
  });
}
