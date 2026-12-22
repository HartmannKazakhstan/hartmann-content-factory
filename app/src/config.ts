// Настройки процесса берутся из окружения (на сервере — /opt/content-factory/.env).
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Config = {
  port: number;
  host: string;
  databasePath: string;
  publicDir: string;
  buildId: string;
  /** Файл с ключами. Экран «Ключи» дописывает его сам, перед записью делает копию. */
  envFile: string;
  /** Папка Резервных копий; копии `.env` перед записью ключа — в `<backupsDir>/env/`. */
  backupsDir: string;
  /** Папка данных (рядом с базой): здесь лежит одноразовый код установки. */
  dataDir: string;
  /** Адрес панели снаружи — для ссылок, которые присылает бот. */
  publicUrl: string;
  /** Cookie входа только по HTTPS (включается само, если адрес панели https://). */
  cookieSecure: boolean;
  /** Заглушка Telegram для проверки на ПК: сообщения бота видны на странице /dev/telegram. */
  telegramFake: boolean;
  /** Адрес Bot API: облачный или локальный telegram-bot-api (127.0.0.1:8081, тикет 16). */
  telegramApiUrl: string;
  /** Команда перезапуска telegram-bot-api после записи TELEGRAM_API_ID/HASH (задаётся в тикете 24). */
  botRestartCmd: string;
  /** Адрес локального telegram-bot-api для мониторинга (тикет 16): работает ли он. */
  botApiLocalUrl: string;
  /** Мониторинг служб, памяти и диска (тикет 24). Только на Linux-сервере; MONITOR=0 — выключить. */
  monitor: boolean;
  /** Почта для вопросов на страницах /privacy и /terms (необязательно). */
  contactEmail: string;
  /** Загрузки из панели по tus, пока не докачаны (тикет 20): `<dataDir>/uploads`. */
  uploadsDir: string;
  /** Файлы Видео: `<dataDir>/videos/<id>/`. */
  videosDir: string;
  /** Программа проверки файлов (тикет 20); на сервере ffprobe из пакета ffmpeg. */
  ffprobe: string;
  /** Звук из Видео для расшифровки (тикет 28); на сервере ffmpeg из того же пакета. */
  ffmpeg: string;
  /** Заглушка ИИ для проверки на ПК: тексты пишутся без запросов к OpenAI и Claude (AI_FAKE=1). */
  aiFake: boolean;
  /** Заглушка Площадок для проверки на ПК (PLATFORMS_FAKE=1): «Подключить» без входа, Публикации выходят на example.test. */
  platformsFake: boolean;
  /** Открытый ключ age для Резервных копий (тикет 16): `/opt/content-factory/backup.pub`. Закрытого на сервере нет. */
  backupPubKey: string;
  /** Программа шифрования копий (тикет 33); на сервере `age` 1.1.1. */
  age: string;
};

declare const __BUILD_ID__: string | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const port = Number(env.PORT ?? 3100);
  // По умолчанию база рядом с app/: на сервере это /opt/content-factory/data (папка из тикета 16).
  const databasePath = env.DATABASE_PATH ?? path.resolve("..", "data", "content-factory.db");
  const dataDir = databasePath === ":memory:" ? path.resolve("..", "data") : path.dirname(databasePath);
  const publicUrl = (env.PUBLIC_URL ?? `http://127.0.0.1:${port}`).replace(/\/+$/, "");
  return {
    port,
    // Сервис слушает только локальный адрес; наружу его выпускает nginx (тикет 10).
    host: env.HOST ?? "127.0.0.1",
    databasePath,
    publicDir: env.PUBLIC_DIR ?? path.join(here, "public"),
    buildId: typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "dev",
    envFile: env.ENV_FILE ?? path.resolve("..", ".env"),
    backupsDir: env.BACKUPS_DIR ?? path.resolve("..", "backups"),
    dataDir,
    publicUrl,
    cookieSecure: publicUrl.startsWith("https://"),
    telegramFake: env.TELEGRAM_FAKE === "1",
    telegramApiUrl: (env.TELEGRAM_BOT_API_URL ?? "https://api.telegram.org").replace(/\/+$/, ""),
    botRestartCmd: env.BOT_API_RESTART_CMD ?? "",
    botApiLocalUrl: (env.BOT_API_LOCAL_URL ?? "http://127.0.0.1:8081").replace(/\/+$/, ""),
    monitor: env.MONITOR ? env.MONITOR !== "0" : process.platform === "linux",
    contactEmail: env.CONTACT_EMAIL ?? "",
    uploadsDir: env.UPLOADS_DIR ?? path.join(dataDir, "uploads"),
    videosDir: env.VIDEOS_DIR ?? path.join(dataDir, "videos"),
    ffprobe: env.FFPROBE ?? "ffprobe",
    ffmpeg: env.FFMPEG ?? "ffmpeg",
    aiFake: env.AI_FAKE === "1",
    platformsFake: env.PLATFORMS_FAKE === "1",
    backupPubKey: env.BACKUP_PUBKEY ?? path.resolve("..", "backup.pub"),
    age: env.AGE ?? "age",
  };
}
