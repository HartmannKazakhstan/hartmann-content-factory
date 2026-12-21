// Бот в службе «веб»: долгий опрос getUpdates, ответы на ссылки ?start=… и /reset.
import { audit } from "./audit.ts";
import type { Ctx } from "./context.ts";
import { handleBotStart } from "./people.ts";
import { finishSetupIfDone } from "./setup.ts";
import type { TgUpdate } from "./telegram.ts";

export async function handleUpdate(ctx: Ctx, u: TgUpdate): Promise<void> {
  const m = u.message;
  if (!m?.from || m.chat.type !== "private" || !m.text) return;
  const text = m.text.trim();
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

  constructor(private ctx: Ctx) {}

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
            await handleUpdate(this.ctx, u);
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
