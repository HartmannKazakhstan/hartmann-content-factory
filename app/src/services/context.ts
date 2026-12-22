// Всё, что нужно службам: база, настройки, часы, Telegram, ключи. В тестах подменяется.
import type { Config } from "../config.ts";
import type { Db } from "../db/index.ts";
import type { TelegramClient } from "./telegram.ts";
import type { SecretStore } from "./secrets.ts";
import type { ProbeResult } from "../domain/intake.ts";

export type Ctx = {
  db: Db;
  config: Config;
  now: () => Date;
  telegram: TelegramClient;
  secrets: SecretStore;
  /** Для «Проверить» на экране «Ключи»; в тестах — заглушка. */
  fetch: typeof fetch;
  /** Выполнить команду на сервере (перезапуск telegram-bot-api). В тестах — заглушка. */
  runCommand: (cmd: string) => Promise<{ ok: boolean; output: string }>;
  log: (msg: string, extra?: unknown) => void;
  /** Проверить файл Видео (ffprobe, тикет 20). В тестах — заглушка. */
  probe: (file: string) => Promise<ProbeResult>;
  /** Свободно на диске с Видео, байт (null — не узнать). В тестах подменяется. */
  freeDisk: () => number | null;
  /** Бот подхватывает новый токен без перезапуска службы. */
  onBotTokenChanged?: () => void;
};

export type Actor = { id: number | null; name: string; ip?: string };

export const iso = (d: Date) => d.toISOString();
