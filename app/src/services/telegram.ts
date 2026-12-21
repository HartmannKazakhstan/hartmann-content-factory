// Бот на этом шаге нужен только для кода входа, Приглашений и сброса пароля (тикет 23).
// HttpTelegram ходит в Bot API, FakeTelegram — заглушка для автотестов и проверки на ПК.

export type TgUser = { id: number; first_name?: string; last_name?: string; username?: string };
export type TgUpdate = {
  update_id: number;
  message?: { message_id: number; chat: { id: number; type: string }; from?: TgUser; text?: string };
};
export type BotInfo = { ok: true; username: string } | { ok: false; error: string };
export type SendOptions = { button?: { text: string; url: string } };

export interface TelegramClient {
  /** Проверка токена (getMe). Без аргумента — текущий токен из .env. */
  getMe(token?: string): Promise<BotInfo>;
  sendMessage(chatId: number, text: string, opts?: SendOptions): Promise<boolean>;
  getUpdates(offset: number, timeoutSec: number, signal?: AbortSignal): Promise<TgUpdate[]>;
}

export class HttpTelegram implements TelegramClient {
  constructor(
    private apiUrl: string,
    private token: () => string | undefined,
    private fetchFn: typeof fetch = fetch,
  ) {}

  private async call<T>(method: string, body: unknown, token = this.token(), signal?: AbortSignal): Promise<T> {
    if (!token) throw new Error("не задан токен бота");
    const res = await this.fetchFn(`${this.apiUrl}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
    if (!json.ok) throw new Error(json.description ?? `HTTP ${res.status}`);
    return json.result as T;
  }

  async getMe(token?: string): Promise<BotInfo> {
    try {
      const me = await this.call<{ username: string }>("getMe", {}, token ?? this.token());
      return { ok: true, username: me.username };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  async sendMessage(chatId: number, text: string, opts: SendOptions = {}): Promise<boolean> {
    // Telegram не принимает кнопки-ссылки на http:// и localhost — тогда ссылка остаётся в тексте.
    const button = opts.button && /^https:\/\/(?!127\.|localhost)/.test(opts.button.url) ? opts.button : undefined;
    try {
      await this.call("sendMessage", {
        chat_id: chatId,
        text,
        link_preview_options: { is_disabled: true },
        ...(button ? { reply_markup: { inline_keyboard: [[{ text: button.text, url: button.url }]] } } : {}),
      });
      return true;
    } catch {
      return false;
    }
  }

  async getUpdates(offset: number, timeoutSec: number, signal?: AbortSignal): Promise<TgUpdate[]> {
    const s = signal ? AbortSignal.any([signal, AbortSignal.timeout((timeoutSec + 10) * 1000)]) : undefined;
    return this.call<TgUpdate[]>("getUpdates", { offset, timeout: timeoutSec, allowed_updates: ["message"] }, undefined, s);
  }
}

export type FakeMessage = { at: string; chatId: number; text: string; button?: { text: string; url: string } };

/** Заглушка: ничего не уходит наружу, сообщения копятся в outbox. */
export class FakeTelegram implements TelegramClient {
  outbox: FakeMessage[] = [];
  private queue: TgUpdate[] = [];
  private nextId = 1;
  username = "hartmann_content_test_bot";
  workingToken: string | null = null;

  async getMe(token?: string): Promise<BotInfo> {
    if (token !== undefined && this.workingToken !== null && token !== this.workingToken) {
      return { ok: false, error: "Unauthorized" };
    }
    return { ok: true, username: this.username };
  }

  async sendMessage(chatId: number, text: string, opts: SendOptions = {}): Promise<boolean> {
    this.outbox.push({ at: new Date().toISOString(), chatId, text, button: opts.button });
    return true;
  }

  async getUpdates(): Promise<TgUpdate[]> {
    const q = this.queue;
    this.queue = [];
    return q;
  }

  /** Имитация: человек написал боту (например, открыл ссылку t.me/…?start=…). */
  makeUpdate(from: TgUser, text: string): TgUpdate {
    return {
      update_id: this.nextId++,
      message: { message_id: this.nextId, chat: { id: from.id, type: "private" }, from, text },
    };
  }

  lastTo(chatId: number): FakeMessage | undefined {
    return this.outbox.filter((m) => m.chatId === chatId).at(-1);
  }
}

/** Ссылка из текста сообщения бота (для тестов и страницы /dev/telegram). */
export function linkIn(text: string): string | undefined {
  return /(https?:\/\/\S+)/.exec(text)?.[1];
}
