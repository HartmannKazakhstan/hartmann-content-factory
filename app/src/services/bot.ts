// Бот в службе «веб»: долгий опрос getUpdates, ответы на ссылки ?start=… и /reset, приём Видео (тикет 27).
import { audit } from "./audit.ts";
import type { Ctx } from "./context.ts";
import { handleBotCallback, handleBotFile, handleBotText, videoFileOf } from "./intake-bot.ts";
import { handleBotStart } from "./people.ts";
import { handleBotVoice, handleNoteCallback, handleNoteText, voiceOf } from "./notes-bot.ts";
import { finishSetupIfDone } from "./setup.ts";
import type { TgUpdate } from "./telegram.ts";

/**
 * Одно сообщение боту. Приём файла может идти минутами (локальный Bot API докачивает до 2000 МБ):
 * с `background` он не задерживает остальные сообщения — служба передаёт сюда `onBackground`.
 */
export async function handleUpdate(ctx: Ctx, u: TgUpdate, onBackground?: (p: Promise<void>) => void): Promise<void> {
  if (u.callback_query) {
    if (u.callback_query.message?.chat.type === "private" || !u.callback_query.message) {
      if (!(await handleNoteCallback(ctx, u.callback_query))) await handleBotCallback(ctx, u.callback_query);
    }
    return;
  }
  const m = u.message;
  if (!m?.from || m.chat.type !== "private") return;
  const file = videoFileOf(m);
  if (file) {
    const job = handleBotFile(ctx, m, file);
    if (onBackground) return onBackground(job);
    return job;
  }
  // Голосовое — Заметка (тикет 46): расшифровка идёт секунды, не задерживаем остальные сообщения.
  const voice = voiceOf(m);
  if (voice) {
    const job = handleBotVoice(ctx, m, voice);
    if (onBackground) return onBackground(job);
    return job;
  }
  if (!m.text) return;
  const text = m.text.trim();
  // Сначала Видео (комментарий, дата выхода), потом Заметки (ответ на «Изменить дату» или новая Заметка).
  if (!text.startsWith("/") && (await handleBotText(ctx, m))) return;
  if (!text.startsWith("/") && (await handleNoteText(ctx, m))) return;
  let payload = "";
  if (text.startsWith("/start")) payload = text.slice(6).trim();
  else if (text.startsWith("/reset")) payload = "reset";
  const reply = await handleBotStart(ctx, m.from, payload);
  // Telegram первого Админа привязан — код установки больше не нужен.
  if (payload.startsWith("bind_")) finishSetupIfDone(ctx);
  await ctx.telegram.sendMessage(m.chat.id, reply.text, { button: reply.button });
}

/** Опрос бота. Нет токена — ждём, пока его введут на экране «Ключи». */
export class BotPoller {
  private stopped = false;
  private abort = new AbortController();
  private offset = 0;
  private wake: (() => void) | null = null;

  private ctx: Ctx;
  constructor(ctx: Ctx) {
    this.ctx = ctx;
  }

  start(): void {
    void this.loop();
  }

  /** Токен сменили — начать заново с новым ботом. */
  reload(): void {
    this.offset = 0;
    this.abort.abort();
    this.abort = new AbortController();
    this.wake?.();
  }

  stop(): void {
    this.stopped = true;
    this.abort.abort();
    this.wake?.();
  }

  private sleep(ms: number) {
    return new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(t);
        resolve();
      };
    });
  }

  private async loop() {
    let failures = 0;
    while (!this.stopped) {
      if (!this.ctx.config.telegramFake && !this.ctx.secrets.has("TELEGRAM_BOT_TOKEN")) {
        await this.sleep(30_000);
        continue;
      }
      try {
        const updates = await this.ctx.telegram.getUpdates(this.offset, this.ctx.config.telegramFake ? 0 : 25, this.abort.signal);
        failures = 0;
        for (const u of updates) {
          this.offset = u.update_id + 1;
          try {
            await handleUpdate(this.ctx, u, (job) => {
              job.catch((e) => {
                this.ctx.log("бот: приём файла не удался", { error: (e as Error).message });
                audit(this.ctx, { id: null, name: "Сервис" }, "bot_error", `Бот не смог принять файл: ${(e as Error).message}`);
              });
            });
          } catch (e) {
            this.ctx.log("бот: ошибка обработки сообщения", { error: (e as Error).message });
            audit(this.ctx, { id: null, name: "Сервис" }, "bot_error", `Бот не смог обработать сообщение: ${(e as Error).message}`);
          }
        }
        if (this.ctx.config.telegramFake) await this.sleep(500);
      } catch (e) {
        if (this.stopped) break;
        if ((e as Error).name !== "AbortError") {
          failures++;
          if (failures === 1 || failures % 20 === 0) this.ctx.log("бот: Bot API не отвечает", { error: (e as Error).message });
        }
        await this.sleep(Math.min(60_000, 2_000 * failures));
      }
    }
  }
}
