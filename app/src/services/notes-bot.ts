// Заметки в боте (тикет 46): голосовое или текст → расшифровка (gpt-transcribe) → ИИ достаёт дату и суть →
// карточка [Сохранить] [Изменить дату] [Отмена]. Голос отличается от Видео по типу сообщения; голосовой файл удаляется.
import { fmtDay, parseEventDay, remindAt, untilLabel, weekday, localDay, normalizeEventDay, NoteError } from "../domain/notes.ts";
import { iso, type Ctx } from "./context.ts";
import { fetchFile } from "./intake-bot.ts";
import { createNote, noteUrl, parseText, transcribeVoice } from "./notes.ts";
import { UserError, byTelegram, type PersonRow } from "./people.ts";
import type { Keyboard, TgCallback, TgFile, TgMessage } from "./telegram.ts";

type DraftRow = {
  id: number;
  person_id: number;
  text: string;
  event_date: string | null;
  language: string;
  voice: number;
  awaiting_date: number;
  chat_id: number;
  message_id: number | null;
  created_at: string;
};

/** Голосовое или аудио-сообщение (не Видео). */
export function voiceOf(m: TgMessage): (TgFile & { duration?: number }) | null {
  return m.voice ?? m.audio ?? null;
}

const getDraft = (ctx: Ctx, id: number) => ctx.db.prepare("SELECT * FROM note_drafts WHERE id = ?").get(id) as DraftRow | undefined;

/** Текст карточки и кнопки. */
export function draftCard(ctx: Ctx, d: DraftRow): { text: string; keyboard: Keyboard } {
  const now = ctx.now();
  const lines = [`📝 Заметка: ${d.text}`];
  if (d.event_date) {
    lines.push(`📅 Событие: ${fmtDay(d.event_date, now)}, ${weekday(d.event_date)} (${untilLabel(d.event_date, now)})`);
    const at = remindAt(d.event_date, 5);
    lines.push(at.getTime() > now.getTime() ? `⏰ «Пора снимать» напомню ${fmtDay(localDay(at), now)} в 10:00` : "⏰ Событие скоро — «Пора снимать» пришлю сразу со Сценариями");
  } else lines.push("📅 Дату события не понял — нажми «Изменить дату».");
  if (d.awaiting_date) lines.push("", "Напиши дату события: например, 30.12, «завтра» или «через неделю».");
  const keyboard: Keyboard = [
    [
      ...(d.event_date ? [{ text: "✅ Сохранить", data: `n:save:${d.id}` }] : []),
      { text: "📅 Изменить дату", data: `n:date:${d.id}` },
    ],
    [{ text: "Отмена", data: `n:cancel:${d.id}` }],
  ];
  return { text: lines.join("\n"), keyboard };
}

async function showDraft(ctx: Ctx, d: DraftRow): Promise<void> {
  const c = draftCard(ctx, d);
  if (d.message_id && (await ctx.telegram.edit(d.chat_id, d.message_id, c.text, c.keyboard))) return;
  const id = await ctx.telegram.send(d.chat_id, c.text, { keyboard: c.keyboard });
  ctx.db.prepare("UPDATE note_drafts SET message_id = ? WHERE id = ?").run(id, d.id);
}

/** Разобрать текст и показать карточку (wait — сообщение «⏳ …», которое станет карточкой). */
async function draftFrom(ctx: Ctx, person: PersonRow, chat: number, raw: string, voice: boolean, wait: number | null): Promise<void> {
  let parsed;
  try {
    parsed = await parseText(ctx, raw);
  } catch (e) {
    const msg = e instanceof UserError ? e.message : "Не получилось разобрать Заметку — попробуй ещё раз.";
    if (!(wait && (await ctx.telegram.edit(chat, wait, `❌ ${msg}`)))) await ctx.telegram.send(chat, `❌ ${msg}`);
    return;
  }
  // Один черновик на человека: новый заменяет прежний.
  ctx.db.prepare("DELETE FROM note_drafts WHERE person_id = ?").run(person.id);
  const id = Number(
    ctx.db
      .prepare("INSERT INTO note_drafts (person_id, text, event_date, language, voice, chat_id, message_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(person.id, parsed.text, parsed.day, parsed.language, voice ? 1 : 0, chat, wait, iso(ctx.now())).lastInsertRowid,
  );
  await showDraft(ctx, getDraft(ctx, id)!);
}

/** Голосовое боту → Заметка. */
export async function handleBotVoice(ctx: Ctx, m: TgMessage, file: TgFile & { duration?: number }): Promise<void> {
  const chat = m.chat.id;
  const person = byTelegram(ctx, m.from!.id);
  if (!person) {
    await ctx.telegram.sendMessage(chat, "Заметки принимаются только от сотрудников. Чтобы попасть в сервис, нужно Приглашение от Админа.");
    return;
  }
  if (file.duration && file.duration > 180) {
    await ctx.telegram.send(chat, "Голосовое длиннее 3 минут — надиктуй Заметку покороче.", { replyTo: m.message_id });
    return;
  }
  const wait = await ctx.telegram.send(chat, "⏳ Расшифровываю голосовое…", { replyTo: m.message_id });
  let heard: string;
  try {
    const got = await fetchFile(ctx, file.file_id);
    heard = await transcribeVoice(ctx, got.path, { name: "voice.ogg", mime: file.mime_type?.startsWith("audio/") ? file.mime_type : "audio/ogg" });
  } catch (e) {
    const msg = e instanceof UserError ? e.message : "Не получилось расшифровать голосовое — попробуй ещё раз или напиши текстом.";
    if (!(wait && (await ctx.telegram.edit(chat, wait, `❌ ${msg}`)))) await ctx.telegram.send(chat, `❌ ${msg}`);
    return;
  }
  if (wait) await ctx.telegram.edit(chat, wait, `🎤 «${heard}»\n⏳ Разбираю…`);
  await draftFrom(ctx, person, chat, heard, true, wait);
}

/**
 * Текст боту, когда Видео не ждёт комментария: ответ на «Изменить дату» или новая Заметка.
 * true — текст обработан здесь.
 */
export async function handleNoteText(ctx: Ctx, m: TgMessage): Promise<boolean> {
  const person = byTelegram(ctx, m.from!.id);
  if (!person) return false;
  const chat = m.chat.id;
  const text = (m.text ?? "").trim();
  const waiting = ctx.db.prepare("SELECT * FROM note_drafts WHERE person_id = ? AND awaiting_date = 1 ORDER BY id DESC LIMIT 1").get(person.id) as DraftRow | undefined;
  if (waiting) {
    const day = parseEventDay(text, ctx.now());
    let ok = day;
    try {
      if (day) normalizeEventDay(day, ctx.now());
    } catch (e) {
      if (e instanceof NoteError) ok = null;
      else throw e;
    }
    if (!ok) {
      await ctx.telegram.send(chat, "Не понял дату. Напиши, например: 30.12, 30.12.2026, «завтра» или «через неделю».");
      return true;
    }
    ctx.db.prepare("UPDATE note_drafts SET event_date = ?, awaiting_date = 0 WHERE id = ?").run(ok, waiting.id);
    await showDraft(ctx, getDraft(ctx, waiting.id)!);
    return true;
  }
  // Короткое «привет» — не Заметка: бот отвечает как раньше, с подсказкой.
  if (text.length < 10 || !/\s/.test(text)) return false;
  const wait = await ctx.telegram.send(chat, "⏳ Разбираю Заметку…", { replyTo: m.message_id });
  await draftFrom(ctx, person, chat, text, false, wait);
  return true;
}

/** Кнопки карточки: n:save|date|cancel:<id>. */
export async function handleNoteCallback(ctx: Ctx, cb: TgCallback): Promise<boolean> {
  const m = /^n:(save|date|cancel):(\d+)$/.exec(cb.data ?? "");
  if (!m) return false;
  const person = byTelegram(ctx, cb.from.id);
  const d = getDraft(ctx, Number(m[2]));
  if (!person || !d || d.person_id !== person.id) {
    await ctx.telegram.answerCallback(cb.id, "Эта карточка уже не действует");
    return true;
  }
  if (m[1] === "cancel") {
    ctx.db.prepare("DELETE FROM note_drafts WHERE id = ?").run(d.id);
    await ctx.telegram.answerCallback(cb.id, "Отменено");
    if (d.message_id) await ctx.telegram.edit(d.chat_id, d.message_id, `✖️ Заметка не сохранена: ${d.text}`);
    return true;
  }
  if (m[1] === "date") {
    ctx.db.prepare("UPDATE note_drafts SET awaiting_date = 1 WHERE id = ?").run(d.id);
    await ctx.telegram.answerCallback(cb.id, "Напиши дату события");
    await showDraft(ctx, getDraft(ctx, d.id)!);
    return true;
  }
  try {
    const n = createNote(ctx, person, { text: d.text, day: d.event_date, language: d.language, source: "bot", voice: d.voice === 1 });
    ctx.db.prepare("DELETE FROM note_drafts WHERE id = ?").run(d.id);
    await ctx.telegram.answerCallback(cb.id, "Заметка сохранена");
    const done = `✅ Заметка сохранена: ${n.text}\n📅 ${fmtDay(n.event_date, ctx.now())}, ${weekday(n.event_date)} (${untilLabel(n.event_date, ctx.now())})\n🎬 Пишу 3 Сценария — пришлю сюда через минуту-две.\n${noteUrl(ctx, n.id)}`;
    if (!(d.message_id && (await ctx.telegram.edit(d.chat_id, d.message_id, done)))) await ctx.telegram.send(d.chat_id, done);
  } catch (e) {
    await ctx.telegram.answerCallback(cb.id, e instanceof UserError ? e.message : "Не сохранилось — попробуй ещё раз", true);
  }
  return true;
}
