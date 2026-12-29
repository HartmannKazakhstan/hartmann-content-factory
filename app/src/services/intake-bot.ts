// Приём Видео ботом (тикет 27, решения тикетов 03 и 09): файл до 2000 МБ через локальный Bot API и комментарий,
// выбор Площадок и времени кнопками, Черновик и напоминание через 30 минут, замена файла ответом на сообщение бота.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  MB,
  REMINDER_MS,
  defaultPlatforms,
  fmtDuration,
  fmtLocal,
  fmtSize,
  parseLocalDateTime,
  timeLabel,
  tooBigFor,
  fmtLimit,
  PLATFORM_MAX_MB,
  type Choice,
  type TimeKind,
} from "../domain/intake.ts";
import { PLATFORM_NAMES } from "../domain/settings.ts";
import { fmtDay } from "../domain/notes.ts";
import { linkVideo, noteForVideo, upcomingNotes } from "./notes.ts";
import { PLATFORMS, type Platform } from "../domain/types.ts";
import { audit } from "./audit.ts";
import { iso, type Ctx } from "./context.ts";
import { deliver } from "./notifications.ts";
import { UserError, byTelegram, getPerson, type PersonRow } from "./people.ts";
import { getSection } from "./settings.ts";
import type { Keyboard, TgCallback, TgFile, TgMessage } from "./telegram.ts";
import {
  createVideo,
  currentFile,
  enabledPlatforms,
  finishChoice,
  getVideo,
  notifyPerson,
  replaceFile,
  setComment,
  type VideoRow,
} from "./videos.ts";

const VIDEO_EXT = /\.(mp4|mov|m4v)$/i;

/** Файл Видео в сообщении: видео или документ с видео (Операторы шлют «файлом», тикет 03). */
export function videoFileOf(m: TgMessage): (TgFile & { file_name: string }) | null {
  if (m.video) return { ...m.video, file_name: m.video.file_name ?? `video-${m.message_id}.mp4` };
  const d = m.document;
  if (d && (d.mime_type?.startsWith("video/") || VIDEO_EXT.test(d.file_name ?? ""))) return { ...d, file_name: d.file_name ?? `video-${m.message_id}.mp4` };
  return null;
}

const platformsOf = (v: VideoRow): Platform[] => PLATFORMS.filter((p) => (JSON.parse(v.platforms) as string[]).includes(p));
const panelUrl = (ctx: Ctx, id: number) => `${ctx.config.publicUrl}/videos/${id}`;

function remember(ctx: Ctx, chatId: number, messageId: number | null, videoId: number) {
  if (messageId) ctx.db.prepare("INSERT OR REPLACE INTO bot_messages (chat_id, message_id, video_id) VALUES (?, ?, ?)").run(chatId, messageId, videoId);
}

// ---------- сообщение выбора

/** Текст и кнопки сообщения бота о Видео на текущем шаге выбора. */
export function choiceMessage(ctx: Ctx, v: VideoRow): { text: string; keyboard: Keyboard } {
  const f = currentFile(ctx, v.id);
  const enabled = enabledPlatforms(ctx);
  const chosen = platformsOf(v);
  const size = f?.size ?? 0;
  const head = [
    `🎬 «${v.title}»`,
    f ? `Файл: ${fmtSize(f.size)} · ${fmtDuration(f.duration_sec)} · ${[f.video_codec, f.width && f.height ? `${f.width}×${f.height}` : ""].filter(Boolean).join(" ")}` : "",
    v.comment ? `Комментарий: ${v.comment}` : "Комментарий: нет — можно прислать текстом, ИИ учтёт его в текстах.",
  ].filter(Boolean);
  const big = enabled.filter((p) => tooBigFor(p, size));
  const warn = big.map((p) => `⚠️ ${PLATFORM_NAMES[p]} принимает файлы до ${fmtLimit(PLATFORM_MAX_MB[p]!)} — Площадка снята.`);

  const note = v.note_id ? noteForVideo(ctx, v.id) : null;
  if (v.status !== "draft" || !v.choice_step) {
    return {
      text: [
        `✅ Видео принято: «${v.title}»`,
        `Площадки: ${chosen.map((p) => PLATFORM_NAMES[p]).join(", ")}`,
        `Выход: ${timeLabel(v.time_kind, v.time_at)}`,
        ...(note ? [`Заметка: ${fmtDay(note.day)} · ${note.text.length > 60 ? note.text.slice(0, 59) + "…" : note.text}`] : []),
        "Тексты для Площадок подготовит ИИ. Заменить файл — пришлите новый ответом на это сообщение.",
      ].join("\n"),
      keyboard: [[{ text: "Открыть в панели", url: panelUrl(ctx, v.id) }]],
    };
  }
  if (v.choice_step === "note") {
    const rows: Keyboard = upcomingNotes(ctx).map((n) => [{ text: n.label, data: `v:${v.id}:n:${n.id}` }]);
    rows.push([{ text: "Без Заметки", data: `v:${v.id}:n:0` }]);
    return { text: [...head, ...warn, "", "К Заметке? Если Видео снято к событию — выбери его: условия из Заметки попадут в тексты."].join("\n"), keyboard: rows };
  }
  if (v.choice_step === "platforms") {
    const buttons = enabled.map((p) =>
      tooBigFor(p, size)
        ? { text: `🚫 ${PLATFORM_NAMES[p]}`, data: `v:${v.id}:big:${p}` }
        : { text: `${chosen.includes(p) ? "✅" : "▫️"} ${PLATFORM_NAMES[p]}`, data: `v:${v.id}:p:${p}` },
    );
    const rows: Keyboard = [];
    for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
    rows.push([{ text: "Дальше →", data: `v:${v.id}:next` }]);
    return { text: [...head, ...warn, "", "Шаг 1 из 2 — Площадки: снимите лишние и нажмите «Дальше»."].join("\n"), keyboard: rows };
  }
  const where = `Площадки: ${chosen.map((p) => PLATFORM_NAMES[p]).join(", ")}`;
  if (v.choice_step === "time") {
    return {
      text: [...head, "", where, "Шаг 2 из 2 — когда выпускать?"].join("\n"),
      keyboard: [
        [{ text: "Сейчас", data: `v:${v.id}:t:now` }, { text: "Ближайший Слот", data: `v:${v.id}:t:slot` }],
        [{ text: "Выбрать дату и время", data: `v:${v.id}:t:date` }],
        [{ text: "← Площадки", data: `v:${v.id}:back` }],
      ],
    };
  }
  return {
    text: [...head, "", where, "Напишите дату и время выхода по Астане, например: 24.12 18:00 или «завтра 10:00»."].join("\n"),
    keyboard: [[{ text: "← Назад", data: `v:${v.id}:t:back` }]],
  };
}

// ---------- файл от Оператора

/** Получить файл у Bot API: локальный (--local) отдаёт путь на диске, облачный — ссылку для скачивания (до 20 МБ). */
export async function fetchFile(ctx: Ctx, fileId: string): Promise<{ path: string; temp: boolean }> {
  const f = await ctx.telegram.getFile(fileId);
  if (path.isAbsolute(f.file_path) && fs.existsSync(f.file_path)) return { path: f.file_path, temp: false };
  const token = ctx.secrets.get("TELEGRAM_BOT_TOKEN");
  const res = await ctx.fetch(`${ctx.config.telegramApiUrl}/file/bot${token}/${f.file_path}`);
  if (!res.ok || !res.body) throw new Error(`Bot API не отдал файл: HTTP ${res.status}`);
  fs.mkdirSync(ctx.config.uploadsDir, { recursive: true });
  const tmp = path.join(ctx.config.uploadsDir, `bot-${crypto.randomBytes(8).toString("hex")}`);
  await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(tmp));
  return { path: tmp, temp: true };
}

/** Файл от бота → проверенный файл для Видео. Ошибку возвращает текстом для Оператора. */
async function receive(ctx: Ctx, file: TgFile & { file_name: string }) {
  let got: { path: string; temp: boolean };
  try {
    got = await fetchFile(ctx, file.file_id);
  } catch (e) {
    ctx.log("бот: файл не получен", { error: (e as Error).message });
    return { error: /too big/i.test((e as Error).message)
      ? "Файл слишком большой для бота. Проверьте, что он до 2000 МБ."
      : "Не получилось скачать файл у Telegram. Попробуйте прислать ещё раз." } as const;
  }
  const probe = await ctx.probe(got.path);
  if (!probe.ok) {
    if (got.temp) fs.rmSync(got.path, { force: true });
    return { error: `Файл не принят: ${probe.reason}. Пришлите видео MP4 или MOV.` } as const;
  }
  // Размер — как его назвал Telegram (на диске он тот же); без него — по файлу.
  const size = file.file_size || fs.statSync(got.path).size;
  return { file: { path: got.path, name: file.file_name, size, probe: probe.info, telegramFileId: file.file_id } } as const;
}

/** Оператор прислал файл: новое Видео-Черновик с кнопками выбора или (ответом на сообщение о Видео) замена файла. */
export async function handleBotFile(ctx: Ctx, m: TgMessage, file: TgFile & { file_name: string }): Promise<void> {
  const chat = m.chat.id;
  const person = byTelegram(ctx, m.from!.id);
  if (!person) {
    await ctx.telegram.sendMessage(chat, "Видео принимаются только от сотрудников. Чтобы попасть в сервис, нужно Приглашение от Админа.");
    return;
  }
  const maxMb = getSection(ctx, "storage").maxUploadMb;
  if (file.file_size && file.file_size > maxMb * MB) {
    await ctx.telegram.send(chat, `Файл ${fmtSize(file.file_size)} — больше лимита ${maxMb} МБ. Сожмите видео или пришлите покороче.`, { replyTo: m.message_id });
    return;
  }

  const replyTo = m.reply_to_message?.message_id;
  const target = replyTo
    ? (ctx.db.prepare("SELECT video_id FROM bot_messages WHERE chat_id = ? AND message_id = ?").get(chat, replyTo) as { video_id: number } | undefined)
    : undefined;

  const wait = await ctx.telegram.send(chat, `⏳ Получаю файл «${file.file_name}»${file.file_size ? ` (${fmtSize(file.file_size)})` : ""}…`, { replyTo: m.message_id });
  const say = async (text: string, keyboard?: Keyboard) => {
    if (wait && (await ctx.telegram.edit(chat, wait, text, keyboard))) return wait;
    return ctx.telegram.send(chat, text, { keyboard });
  };
  const got = await receive(ctx, file);
  if ("error" in got) {
    await say(`❌ ${got.error}`);
    return;
  }

  if (target) {
    try {
      const { version, resubmitted, textsHeld } = await replaceFile(ctx, person, target.video_id, got.file, "bot");
      const v = getVideo(ctx, target.video_id)!;
      const msg = await say(`🔁 Файл Видео «${v.title}» заменён: версия ${version} (${fmtSize(got.file.size)}). Прежний файл остался в истории.${resubmitted ? "\nВидео снова ждёт Одобрения Админа." : ""}${textsHeld ? "\n⚠️ Тексты написаны по прежнему файлу, поэтому Публикации ждут. Откройте Видео в панели: перепишите тексты или оставьте прежние." : ""}`,
        [[{ text: "Открыть в панели", url: panelUrl(ctx, v.id) }]]);
      remember(ctx, chat, msg, v.id);
    } catch (e) {
      if (fs.existsSync(got.file.path) && got.file.path.startsWith(ctx.config.uploadsDir)) fs.rmSync(got.file.path, { force: true });
      await say(`❌ ${e instanceof UserError ? e.message : "Файл заменить не получилось."}`);
    }
    return;
  }

  const { checked } = defaultPlatforms(enabledPlatforms(ctx), got.file.size);
  let v = createVideo(ctx, person, { source: "bot", comment: m.caption ?? "", file: got.file, choice: null, platforms: checked });
  // Шаг «К Заметке?» — только когда в ближайшие 14 дней есть события (тикет 46).
  if (upcomingNotes(ctx).length) {
    ctx.db.prepare("UPDATE videos SET choice_step = 'note' WHERE id = ?").run(v.id);
    v = getVideo(ctx, v.id)!;
  }
  const cm = choiceMessage(ctx, v);
  const msg = await say(cm.text, cm.keyboard);
  remember(ctx, chat, msg, v.id);
}

// ---------- кнопки выбора

export async function handleBotCallback(ctx: Ctx, cb: TgCallback): Promise<void> {
  const m = /^v:(\d+):(p|big|next|back|t|n):?(\w*)$/.exec(cb.data ?? "");
  const msg = cb.message;
  if (!m || !msg) return ctx.telegram.answerCallback(cb.id);
  const person = byTelegram(ctx, cb.from.id);
  const v = getVideo(ctx, Number(m[1]));
  if (!person || !v || (v.author_id !== person.id && person.role !== "admin")) return ctx.telegram.answerCallback(cb.id, "Это Видео не ваше");
  if (v.status !== "draft" || !v.choice_step) {
    await ctx.telegram.answerCallback(cb.id, "Выбор для этого Видео уже сделан");
    const cm = choiceMessage(ctx, v);
    await ctx.telegram.edit(msg.chat.id, msg.message_id, cm.text, cm.keyboard);
    return;
  }
  const [, , action, arg] = m;
  const chosen = platformsOf(v);
  const set = (fields: Record<string, unknown>) => {
    const keys = Object.keys(fields);
    ctx.db.prepare(`UPDATE videos SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
      .run(...(Object.values(fields) as any[]), iso(ctx.now()), v.id);
  };

  if (action === "n") {
    const noteId = Number(arg);
    if (noteId) {
      try {
        linkVideo(ctx, person, v.id, noteId);
      } catch (e) {
        return ctx.telegram.answerCallback(cb.id, e instanceof UserError ? e.message : "Не получилось привязать", true);
      }
    }
    set({ choice_step: "platforms" });
  } else if (action === "big") {
    const p = arg as Platform;
    return ctx.telegram.answerCallback(cb.id, `${PLATFORM_NAMES[p] ?? p} не примет такой большой файл`, true);
  }
  if (action === "p") {
    const p = arg as Platform;
    if (!PLATFORMS.includes(p)) return ctx.telegram.answerCallback(cb.id);
    set({ platforms: JSON.stringify(chosen.includes(p) ? chosen.filter((x) => x !== p) : [...chosen, p]) });
  } else if (action === "next") {
    if (chosen.length === 0) return ctx.telegram.answerCallback(cb.id, "Отметьте хотя бы одну Площадку", true);
    set({ choice_step: "time" });
  } else if (action === "back") {
    set({ choice_step: "platforms" });
  } else if (action === "t") {
    if (arg === "date") set({ choice_step: "date" });
    else if (arg === "back") set({ choice_step: "time" });
    else if (arg === "now" || arg === "slot") {
      const kind: TimeKind = arg === "now" ? "now" : "next_slot";
      await complete(ctx, person, v, { platforms: chosen, time: { kind } }, msg.chat.id, msg.message_id);
      return ctx.telegram.answerCallback(cb.id, "Видео принято");
    }
  }
  await ctx.telegram.answerCallback(cb.id);
  const cm = choiceMessage(ctx, getVideo(ctx, v.id)!);
  await ctx.telegram.edit(msg.chat.id, msg.message_id, cm.text, cm.keyboard);
}

async function complete(ctx: Ctx, person: PersonRow, v: VideoRow, choice: Choice, chat: number, messageId: number | null) {
  // Площадку могли выключить в Настройках, пока Оператор выбирал.
  const enabled = enabledPlatforms(ctx);
  const platforms = choice.platforms.filter((p) => enabled.includes(p));
  const done = finishChoice(ctx, person, v.id, { ...choice, platforms: platforms.length ? platforms : choice.platforms });
  const cm = choiceMessage(ctx, done);
  if (!messageId || !(await ctx.telegram.edit(chat, messageId, cm.text, cm.keyboard))) remember(ctx, chat, await ctx.telegram.send(chat, cm.text, { keyboard: cm.keyboard }), v.id);
}

// ---------- текст от Оператора: комментарий или дата

/** Последний незаконченный выбор человека. */
function openDraft(ctx: Ctx, person: PersonRow): VideoRow | undefined {
  return ctx.db
    .prepare("SELECT * FROM videos WHERE author_id = ? AND status = 'draft' AND choice_step IS NOT NULL ORDER BY id DESC LIMIT 1")
    .get(person.id) as VideoRow | undefined;
}

/** true — текст относился к Видео (комментарий или дата выхода). */
export async function handleBotText(ctx: Ctx, m: TgMessage): Promise<boolean> {
  const person = byTelegram(ctx, m.from!.id);
  if (!person) return false;
  const v = openDraft(ctx, person);
  if (!v) return false;
  const chat = m.chat.id;
  const text = (m.text ?? "").trim();
  const lastMsg = ctx.db.prepare("SELECT message_id FROM bot_messages WHERE chat_id = ? AND video_id = ? ORDER BY message_id DESC LIMIT 1")
    .get(chat, v.id) as { message_id: number } | undefined;

  if (v.choice_step === "date") {
    const at = parseLocalDateTime(text, ctx.now());
    if (!at || at.getTime() <= ctx.now().getTime()) {
      await ctx.telegram.send(chat, "Не понял дату или она уже прошла. Напишите, например: 24.12 18:00 или «завтра 10:00» (время Астаны).");
      return true;
    }
    await complete(ctx, person, v, { platforms: platformsOf(v), time: { kind: "exact", at: at.toISOString() } }, chat, null);
    return true;
  }
  const upd = setComment(ctx, v.id, text);
  await ctx.telegram.send(chat, `✍️ Комментарий к Видео «${upd.title}» сохранён — ИИ учтёт его в текстах.`);
  if (lastMsg) {
    const cm = choiceMessage(ctx, upd);
    await ctx.telegram.edit(chat, lastMsg.message_id, cm.text, cm.keyboard);
  }
  return true;
}

// ---------- напоминание через 30 минут (тикет 09)

/** Черновики, где выбор не закончен 30 минут: одно напоминание в боте и Уведомление в панели. */
export async function sendDraftReminders(ctx: Ctx): Promise<number> {
  const edge = iso(new Date(ctx.now().getTime() - REMINDER_MS));
  const rows = ctx.db
    .prepare("SELECT * FROM videos WHERE status = 'draft' AND choice_step IS NOT NULL AND reminded_at IS NULL AND created_at <= ?")
    .all(edge) as VideoRow[];
  for (const v of rows) {
    ctx.db.prepare("UPDATE videos SET reminded_at = ? WHERE id = ?").run(iso(ctx.now()), v.id);
    const author = getPerson(ctx, v.author_id);
    if (!author) continue;
    const created = fmtLocal(v.created_at);
    await deliver(ctx, [author], {
      kind: "draft_reminder", title: "Выбор для Видео не закончен", body: `«${v.title}» (получено ${created}) ждёт в Черновиках и само не уйдёт.`, videoId: v.id,
    }, async (who) => {
      const cm = choiceMessage(ctx, v);
      const id = await ctx.telegram.send(who.telegram_id!, `⏰ Вы не закончили выбор — Видео ждёт в Черновиках и само не уйдёт.\n\n${cm.text}`, { keyboard: cm.keyboard });
      remember(ctx, who.telegram_id!, id, v.id);
      return id !== null;
    });
    audit(ctx, { id: null, name: "Сервис" }, "video_reminder", `Напоминание о Черновике №${v.id} «${v.title}» — ${author.display_name}`);
  }
  return rows.length;
}

export { notifyPerson };
