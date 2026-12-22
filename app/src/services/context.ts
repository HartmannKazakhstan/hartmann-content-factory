// Всё, что нужно службам: база, настройки, часы, Telegram, ключи. В тестах подменяется.
import type { Config } from "../config.ts";
import type { Db } from "../db/index.ts";
import type { TelegramClient } from "./telegram.ts";
import type { SecretStore } from "./secrets.ts";
import type { ProbeResult } from "../domain/intake.ts";
import type { Platform } from "../domain/types.ts";
import type { PlatformAdapter } from "../platforms/adapter.ts";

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
  /** Вытащить звук из Видео в mp3 (ffmpeg, тикет 28). В тестах — заглушка. */
  extractAudio: (file: string, out: string, kbps: number) => Promise<AudioResult>;
  /** Снять один кадр Видео в JPEG для превью (ffmpeg, тикет 44). В тестах — заглушка. */
  extractFrame: (file: string, out: string, atSec: number) => Promise<FrameResult>;
  /** Свободно на диске с Видео, байт (null — не узнать). В тестах подменяется. */
  freeDisk: () => number | null;
  /** Зашифровать файл открытым ключом age (Резервные копии, тикет 33). В тестах — заглушка. */
  encrypt: (input: string, output: string, recipientsFile: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Адаптеры Площадок вместо настоящих (автотесты, PLATFORMS_FAKE=1). */
  adapters?: Partial<Record<Platform, PlatformAdapter>>;
  /** Бот подхватывает новый токен без перезапуска службы. */
  onBotTokenChanged?: () => void;
};

export type AudioResult = { ok: true } | { ok: false; noAudio: boolean; reason: string };

export type FrameResult = { ok: true } | { ok: false; reason: string };

export type Actor = { id: number | null; name: string; ip?: string };

export const iso = (d: Date) => d.toISOString();
