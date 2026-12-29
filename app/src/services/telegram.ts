// Бот: код входа, Приглашения, сброс пароля (тикет 23), приём Видео с кнопками выбора (тикет 27).
// HttpTelegram ходит в Bot API, FakeTelegram — заглушка для автотестов и проверки на ПК.
import fs from "node:fs";

export type TgUser = { id: number; first_name?: string; last_name?: string; username?: string };
export type TgFile = { file_id: string; file_unique_id?: string; file_size?: number; file_name?: string; mime_type?: string };
export type TgMessage = {
  message_id: number;
  chat: { id: number; type: string };
  from?: TgUser;
  text?: string;
  caption?: string;
  video?: TgFile & { duration?: number; width?: number; height?: number };
  document?: TgFile;
  /** Голосовое (Заметка, тикет 46) и аудиофайл. */
  voice?: TgFile & { duration?: number };
  audio?: TgFile & { duration?: number };
  reply_to_message?: { message_id: number };
};
export type TgCallback = { id: string; from: TgUser; data?: string; message?: { message_id: number; chat: { id: number; type: string } } };
export type TgUpdate = { update_id: number; message?: TgMessage; callback_query?: TgCallback };
export type BotInfo = { ok: true; username: string } | { ok: false; error: string };
export type SendOptions = { button?: { text: string; url: string } };
/** Кнопка под сообщением: data — нажатие приходит боту, url — ссылка. */
export type InlineButton = { text: string; data?: string; url?: string };
export type Keyboard = InlineButton[][];

export interface TelegramClient {
  /** Проверка токена (getMe). Без аргумента — текущий токен из .env. */
  getMe(token?: string): Promise<BotInfo>;
  sendMessage(chatId: number, text: string, opts?: SendOptions): Promise<boolean>;
  getUpdates(offset: number, timeoutSec: number, signal?: AbortSignal): Promise<TgUpdate[]>;
  /** Сообщение с кнопками; возвращает его номер (для правки и ответов) или null. */
  send(chatId: number, text: string, opts?: { keyboard?: Keyboard; replyTo?: number }): Promise<number | null>;
  edit(chatId: number, messageId: number, text: string, keyboard?: Keyboard): Promise<boolean>;
  answerCallback(callbackId: string, text?: string, alert?: boolean): Promise<void>;
  /** Путь к файлу: у локального Bot API (--local) — путь на диске сервера. Большой файл он сначала скачивает сам. */
  getFile(fileId: string): Promise<{ file_path: string; file_size?: number }>;
  /** Отправить файл документом (Резервная копия, тикет 33); номер сообщения. Ошибка — исключение с текстом Telegram. */
  sendDocument(chatId: number, file: string, fileName: string, caption: string): Promise<number>;
  /** Удалить сообщение бота (лишние копии в Telegram). false — Telegram не дал. */
  deleteMessage(chatId: number, messageId: number): Promise<boolean>;
}

/** Telegram не принимает кнопки-ссылки на http:// и localhost — такие кнопки убираем (ссылка остаётся в тексте). */
const okUrl = (url: string) => /^https:\/\/(?!127\.|localhost)/.test(url);
function markup(keyboard?: Keyboard) {
  if (!keyboard) return {};
  const rows = keyboard
    .map((r) => r.filter((b) => b.data !== undefined || (b.url && okUrl(b.url))).map((b) => (b.data !== undefined ? { text: b.text, callback_data: b.data } : { text: b.text, url: b.url })))
    .filter((r) => r.length);
  return { reply_markup: { inline_keyboard: rows } };
}

export class HttpTelegram implements TelegramClient {
  private apiUrl: string;
  private token: () => string | undefined;
  private fetchFn: typeof fetch;
  constructor(apiUrl: string, token: () => string | undefined, fetchFn: typeof fetch = fetch) {
    this.apiUrl = apiUrl;
    this.token = token;
    this.fetchFn = fetchFn;
  }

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
    const button = opts.button && okUrl(opts.button.url) ? opts.button : undefined;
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
    return this.call<TgUpdate[]>("getUpdates", { offset, timeout: timeoutSec, allowed_updates: ["message", "callback_query"] }, undefined, s);
  }

  async send(chatId: number, text: string, opts: { keyboard?: Keyboard; replyTo?: number } = {}): Promise<number | null> {
    try {
      const m = await this.call<{ message_id: number }>("sendMessage", {
        chat_id: chatId,
        text,
        link_preview_options: { is_disabled: true },
        ...(opts.replyTo ? { reply_parameters: { message_id: opts.replyTo, allow_sending_without_reply: true } } : {}),
        ...markup(opts.keyboard),
      });
      return m.message_id;
    } catch {
      return null;
    }
  }

  async edit(chatId: number, messageId: number, text: string, keyboard?: Keyboard): Promise<boolean> {
    try {
      await this.call("editMessageText", { chat_id: chatId, message_id: messageId, text, link_preview_options: { is_disabled: true }, ...markup(keyboard ?? []) });
      return true;
    } catch (e) {
      return /not modified/.test((e as Error).message);
    }
  }

  async answerCallback(callbackId: string, text?: string, alert = false): Promise<void> {
    await this.call("answerCallbackQuery", { callback_query_id: callbackId, ...(text ? { text, show_alert: alert } : {}) }).catch(() => {});
  }

  async getFile(fileId: string): Promise<{ file_path: string; file_size?: number }> {
    // Локальный Bot API сначала докачивает файл до 2000 МБ к себе — ждём до 30 минут.
    return this.call("getFile", { file_id: fileId }, undefined, AbortSignal.timeout(30 * 60_000));
  }

  async sendDocument(chatId: number, file: string, fileName: string, caption: string): Promise<number> {
    const token = this.token();
    if (!token) throw new Error("не задан токен бота");
    // Файл уходит потоком (openAsBlob), в память целиком не читается.
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("caption", caption);
    form.append("document", await fs.openAsBlob(file), fileName);
    const res = await this.fetchFn(`${this.apiUrl}/bot${token}/sendDocument`, { method: "POST", body: form, signal: AbortSignal.timeout(10 * 60_000) });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: { message_id: number }; description?: string };
    if (!json.ok || !json.result) throw new Error(json.description ?? `HTTP ${res.status}`);
    return json.result.message_id;
  }

  async deleteMessage(chatId: number, messageId: number): Promise<boolean> {
    try {
      await this.call("deleteMessage", { chat_id: chatId, message_id: messageId });
      return true;
    } catch {
      return false;
    }
  }
}

export type FakeMessage = {
  at: string;
  chatId: number;
  text: string;
  button?: { text: string; url: string };
  messageId: number;
  keyboard?: Keyboard;
  replyTo?: number;
  edited?: boolean;
  /** Документ: имя и путь к копии файла (заглушка сохраняет, что пришло бы человеку). */
  document?: { name: string; bytes: Buffer };
  deleted?: boolean;
};

/** Заглушка: ничего не уходит наружу, сообщения копятся в outbox. */
export class FakeTelegram implements TelegramClient {
  outbox: FakeMessage[] = [];
  private queue: TgUpdate[] = [];
  private nextId = 1;
  username = "hartmann_content_test_bot";
  workingToken: string | null = null;
  /** file_id → путь на диске (как у локального Bot API). */
  files = new Map<string, string>();
  callbacks: { id: string; text?: string }[] = [];
  private nextMessage = 1000;

  async getMe(token?: string): Promise<BotInfo> {
    if (token !== undefined && this.workingToken !== null && token !== this.workingToken) {
      return { ok: false, error: "Unauthorized" };
    }
    return { ok: true, username: this.username };
  }

  async sendMessage(chatId: number, text: string, opts: SendOptions = {}): Promise<boolean> {
    this.outbox.push({ at: new Date().toISOString(), chatId, text, button: opts.button, messageId: this.nextMessage++ });
    return true;
  }

  async send(chatId: number, text: string, opts: { keyboard?: Keyboard; replyTo?: number } = {}): Promise<number | null> {
    const messageId = this.nextMessage++;
    this.outbox.push({ at: new Date().toISOString(), chatId, text, keyboard: opts.keyboard, replyTo: opts.replyTo, messageId });
    return messageId;
  }

  async edit(chatId: number, messageId: number, text: string, keyboard?: Keyboard): Promise<boolean> {
    const m = this.outbox.find((x) => x.chatId === chatId && x.messageId === messageId);
    if (!m) return false;
    Object.assign(m, { text, keyboard, edited: true });
    return true;
  }

  async answerCallback(callbackId: string, text?: string): Promise<void> {
    this.callbacks.push({ id: callbackId, text });
  }

  /** Ответ Telegram на следующую отправку документа: ошибка (например, «chat not found»). */
  documentError: string | null = null;
  /** Telegram не даёт удалять сообщения (например, старше 48 ч). */
  deleteRefused = false;

  async sendDocument(chatId: number, file: string, fileName: string, caption: string): Promise<number> {
    if (this.documentError) throw new Error(this.documentError);
    const messageId = this.nextMessage++;
    this.outbox.push({ at: new Date().toISOString(), chatId, text: caption, messageId, document: { name: fileName, bytes: fs.readFileSync(file) } });
    return messageId;
  }

  async deleteMessage(chatId: number, messageId: number): Promise<boolean> {
    if (this.deleteRefused) return false;
    const m = this.outbox.find((x) => x.chatId === chatId && x.messageId === messageId);
    if (!m || m.deleted) return false;
    m.deleted = true;
    return true;
  }

  async getFile(fileId: string): Promise<{ file_path: string; file_size?: number }> {
    const p = this.files.get(fileId);
    if (!p) throw new Error("Bad Request: file not found");
    return { file_path: p };
  }

  /** Имитация: человек нажал кнопку под сообщением бота. */
  makeCallback(from: TgUser, messageId: number, data: string): TgUpdate {
    return { update_id: this.nextId++, callback_query: { id: `cb${this.nextId}`, from, data, message: { message_id: messageId, chat: { id: from.id, type: "private" } } } };
  }

  /** Имитация: человек прислал файл (как документ) с подписью, возможно ответом на сообщение бота. */
  makeFileUpdate(from: TgUser, file: { id: string; name: string; size: number; path: string }, caption?: string, replyTo?: number): TgUpdate {
    this.files.set(file.id, file.path);
    return {
      update_id: this.nextId++,
      message: {
        message_id: this.nextId,
        chat: { id: from.id, type: "private" },
        from,
        caption,
        document: { file_id: file.id, file_name: file.name, file_size: file.size, mime_type: "video/mp4" },
        ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}),
      },
    };
  }

  /** Имитация: человек прислал голосовое (файл лежит на диске, как у локального Bot API). */
  makeVoiceUpdate(from: TgUser, file: { id: string; path: string; duration?: number }): TgUpdate {
    this.files.set(file.id, file.path);
    return {
      update_id: this.nextId++,
      message: {
        message_id: this.nextId,
        chat: { id: from.id, type: "private" },
        from,
        voice: { file_id: file.id, mime_type: "audio/ogg", duration: file.duration ?? 6 },
      },
    };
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
