// Настройки процесса берутся из окружения (на сервере — /opt/content-factory/.env).
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Config = {
  port: number;
  host: string;
  databasePath: string;
  publicDir: string;
  buildId: string;
};

declare const __BUILD_ID__: string | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return {
    port: Number(env.PORT ?? 3100),
    // Сервис слушает только локальный адрес; наружу его выпускает nginx (тикет 10).
    host: env.HOST ?? "127.0.0.1",
    // По умолчанию база рядом с app/: на сервере это /opt/content-factory/data (папка из тикета 16).
    databasePath: env.DATABASE_PATH ?? path.resolve("..", "data", "content-factory.db"),
    publicDir: env.PUBLIC_DIR ?? path.join(here, "public"),
    buildId: typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "dev",
  };
}
