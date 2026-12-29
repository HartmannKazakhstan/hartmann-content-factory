// Telegram-канал (тикеты 03, 14): тот же бот, он админ канала. Видео от бота — по file_id (без повторной загрузки),
// из панели — файлом через локальный Bot API (до 2000 МБ). Правка подписи — editMessageCaption (до 1024 знаков).
import fs from "node:fs";
import { PlatformError, failure, type PlatformAdapter, type PublishInput, type PublishResult, type UpdateResult } from "./adapter.ts";
import { http, type Fetch } from "./http.ts";

export type Deps = {
  fetch: Fetch;
  apiUrl: string;
  token: () => string | undefined;
  /** id канала (-100…) строкой; username — для ссылки на пост, если канал публичный. */
  chatId: string;
  username: string;
};

/** «Бот не в канале / без прав» — канал надо подключить заново. */
const lostAccess = (d: string) => /chat not found|not enough rights|bot is not a member|kicked|have no rights|CHAT_ADMIN_REQUIRED|need administrator rights/i.test(d);

export function postUrl(chatId: string, username: string, messageId: number | string): string {
  if (username) return `https://t.me/${username.replace(/^@/, "")}/${messageId}`;
  return `https://t.me/c/${chatId.replace(/^-100/, "")}/${messageId}`;
}

async function call(d: Deps, method: string, body: BodyInit | object, timeoutMs = 60_000): Promise<any> {
  const token = d.token();
  if (!token) throw new PlatformError("не задан токен бота");
  const isForm = body instanceof FormData;
  const r = await http(d.fetch, `${d.apiUrl}/bot${token}/${method}`, {
    method: "POST",
    headers: isForm ? {} : { "content-type": "application/json" },
    body: isForm ? body : JSON.stringify(body),
  }, timeoutMs);
  if (!r.body?.ok) {
    const desc = String(r.body?.description ?? `HTTP ${r.status}`);
    throw new PlatformError(`Telegram: ${desc}`.slice(0, 240), r.status === 401 || lostAccess(desc));
  }
  return r.body.result;
}

/** Проверка канала при подключении: бот админ и может публиковать и править. */
export async function checkChannel(d: Omit<Deps, "chatId" | "username">, channel: string): Promise<{ chatId: string; title: string; username: string }> {
  const chat = await call({ ...d, chatId: "", username: "" }, "getChat", { chat_id: channel });
  if (chat.type !== "channel") throw new PlatformError("Это не канал: укажите @имя канала или его id (-100…)");
  const me = await call({ ...d, chatId: "", username: "" }, "getMe", {});
  const m = await call({ ...d, chatId: "", username: "" }, "getChatMember", { chat_id: chat.id, user_id: me.id });
  if (m.status !== "administrator" && m.status !== "creator") throw new PlatformError(`Бот @${me.username} не админ канала — добавьте его в админы`);
  if (m.can_post_messages === false) throw new PlatformError("У бота нет права «Публикация сообщений» в канале");
  const noEdit = m.can_edit_messages === false;
  return { chatId: String(chat.id), title: `${chat.title ?? ""}${noEdit ? " (без права правки)" : ""}`, username: chat.username ? `@${chat.username}` : "" };
}

export class TelegramChannelAdapter implements PlatformAdapter {
  readonly platform = "telegram" as const;
  private d: Deps;
  constructor(d: Deps) {
    this.d = d;
  }

  async publish(i: PublishInput): Promise<PublishResult> {
    try {
      if (!this.d.chatId) throw new PlatformError("Канал не подключён", true);
      const caption = i.text.slice(0, 1024);
      let msg: any;
      if (i.telegramFileId) {
        try {
          msg = await call(this.d, "sendVideo", { chat_id: this.d.chatId, video: i.telegramFileId, caption, supports_streaming: true }, 5 * 60_000);
        } catch (e) {
          if ((e as PlatformError).accessExpired) throw e;
          msg = null; // file_id устарел — грузим файл
        }
      }
      if (!msg) {
        const fd = new FormData();
        fd.set("chat_id", this.d.chatId);
        fd.set("caption", caption);
        fd.set("supports_streaming", "true");
        if (i.width) fd.set("width", String(i.width));
        if (i.height) fd.set("height", String(i.height));
        if (i.durationSec) fd.set("duration", String(Math.round(i.durationSec)));
        fd.set("video", await fs.openAsBlob(i.videoPath, { type: "video/mp4" }), "video.mp4");
        msg = await call(this.d, "sendVideo", fd, 60 * 60_000);
      }
      return { ok: true, externalId: String(msg.message_id), url: postUrl(this.d.chatId, this.d.username, msg.message_id) };
    } catch (e) {
      return failure(e);
    }
  }

  async updateText(id: string, t: { text: string }): Promise<UpdateResult> {
    try {
      await call(this.d, "editMessageCaption", { chat_id: this.d.chatId, message_id: Number(id), caption: t.text.slice(0, 1024) }).catch((e) => {
        if (/not modified/i.test((e as Error).message)) return null; // текст тот же
        throw e;
      });
      return { ok: true };
    } catch (e) {
      return failure(e);
    }
  }

  async remove(id: string): Promise<UpdateResult> {
    try {
      await call(this.d, "deleteMessage", { chat_id: this.d.chatId, message_id: Number(id) }).catch((e) => {
        if (/message to delete not found/i.test((e as Error).message)) return null; // уже удалено
        throw e;
      });
      return { ok: true };
    } catch (e) {
      return failure(e);
    }
  }
}
