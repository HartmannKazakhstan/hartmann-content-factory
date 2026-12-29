// Адаптер Площадки (тикеты 10, 30): у каждой Площадки свой, способ выбирается в Настройках.
// В автотестах и при PLATFORMS_FAKE=1 вместо настоящих API — FakeAdapter, наружу ничего не уходит.
import type { Platform } from "../domain/types.ts";

export type PublishInput = {
  videoPath: string;
  size: number;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  /** Подписанная ссылка на файл на 24 ч (Instagram, Threads, Buffer, длинное видео Facebook забирают файл сами). */
  videoUrl: string;
  /** file_id в Telegram, если Видео пришло через бота: канал получает его без повторной загрузки. */
  telegramFileId: string | null;
  title: string;
  /** Готовый пост: текст + подпись + хештеги. */
  text: string;
  hashtags: string[];
};

/** Публикация вышла; pending — Площадка ещё обрабатывает (Buffer), спросить позже через poll(). */
export type PublishResult =
  | { ok: true; externalId: string; url: string | null; pending?: false }
  | { ok: true; externalId: string; url: null; pending: true }
  | { ok: false; error: string; accessExpired?: boolean };

export type UpdateResult = { ok: true } | { ok: false; error: string; accessExpired?: boolean };

export interface PlatformAdapter {
  readonly platform: Platform;
  publish(input: PublishInput): Promise<PublishResult>;
  /** Узнать, вышла ли отложенная (pending) Публикация. */
  poll?(externalId: string): Promise<PublishResult>;
  /** Обновить текст вышедшей Публикации (YouTube, Facebook, Telegram — тикет 14). */
  updateText?(externalId: string, input: { title: string; text: string; hashtags: string[] }): Promise<UpdateResult>;
  /** Удалить вышедший пост (YouTube, Facebook, Telegram, Threads). */
  remove?(externalId: string): Promise<UpdateResult>;
}

/** Ошибка Площадки внутри адаптера: accessExpired — доступ истёк или отозван (Публикация ждёт подключения). */
export class PlatformError extends Error {
  accessExpired: boolean;
  constructor(message: string, accessExpired = false) {
    super(message);
    this.accessExpired = accessExpired;
  }
}

/** Ошибку адаптера — в результат публикации. */
export function failure(e: unknown): { ok: false; error: string; accessExpired?: boolean } {
  if (e instanceof PlatformError) return { ok: false, error: e.message, accessExpired: e.accessExpired };
  const err = e as Error;
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return { ok: false, error: "Площадка не ответила вовремя" };
  // fetch прячет настоящую причину (ECONNRESET, ETIMEDOUT, DNS…) в cause.
  const cause = (err as any)?.cause;
  const why = cause ? ` (${[cause.code, cause.message].filter(Boolean).join(": ")})` : "";
  return { ok: false, error: `сбой связи: ${err?.message ?? String(e)}${why}`.slice(0, 300) };
}

/** Заглушка для тестов и локального запуска: отвечает по сценарию, запоминает вызовы. */
export class FakeAdapter implements PlatformAdapter {
  calls: PublishInput[] = [];
  updates: { externalId: string; text: string; title: string }[] = [];
  updateScript: UpdateResult[] = [];
  removed: string[] = [];
  removeScript: UpdateResult[] = [];
  readonly platform: Platform;
  script: PublishResult[];
  constructor(platform: Platform, script: PublishResult[] = []) {
    this.platform = platform;
    this.script = script;
  }
  async publish(input: PublishInput): Promise<PublishResult> {
    this.calls.push(input);
    return this.script.shift() ?? { ok: true, externalId: `${this.platform}-${this.calls.length}`, url: `https://example.test/${this.platform}/${this.calls.length}` };
  }
  async poll(externalId: string): Promise<PublishResult> {
    return this.script.shift() ?? { ok: true, externalId, url: `https://example.test/${this.platform}/${externalId}` };
  }
  async updateText(externalId: string, input: { title: string; text: string }): Promise<UpdateResult> {
    this.updates.push({ externalId, text: input.text, title: input.title });
    return this.updateScript.shift() ?? { ok: true };
  }
  async remove(externalId: string): Promise<UpdateResult> {
    this.removed.push(externalId);
    return this.removeScript.shift() ?? { ok: true };
  }
}
