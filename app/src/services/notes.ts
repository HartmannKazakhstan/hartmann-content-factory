// Заметки (тикеты 45, 46): события компании, Сценарии от ИИ (очередь работника), напоминания «Пора снимать»
// и в день события, привязка Видео, хранение 1 год (с Видео — всегда). Видят все, правит автор или Админ.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { VIDEO_STATUS_LABEL } from "../domain/intake.ts";
import {
  LINK_WINDOW_DAYS,
  NOTE_LANGS,
  NOTE_LANG_LABEL,
  NOTE_LIMITS,
  NOTE_STATUS_LABEL,
  NoteError,
  SCENARIO_STATUSES,
  SCENARIO_STATUS_LABEL,
  SCENARIO_WAIT_MS,
  TODAY_HOUR,
  addDays,
  atLocal,
  canEditNote,
  daysUntil,
  expired,
  fmtDay,
  localDay,
  monthShort,
  normalizeEventDay,
  normalizeNoteText,
  normalizeRemindDays,
  noteStatus,
  remindAt,
  remindKey,
  scenarioText,
  untilLabel,
  weekday,
  type NoteLang,
  type ParsedNote,
  type Scenario,
  type ScenarioStatus,
} from "../domain/notes.ts";
import { PLATFORM_NAMES } from "../domain/settings.ts";
import { TextsError } from "../domain/texts.ts";
import { PLATFORMS, type Platform } from "../domain/types.ts";
import { parseNote, transcribe, writeScenarios } from "./ai.ts";
import { audit } from "./audit.ts";
import { iso, type Ctx } from "./context.ts";
import { deliver } from "./notifications.ts";
import { UserError, activePeople, actorOf, getPerson, type PersonRow } from "./people.ts";
import { getSection } from "./settings.ts";
import { thumbsOf } from "./thumbs.ts";
import { personOf, visibleVideo } from "./videos.ts";

export type NoteRow = {
  id: number;
  author_id: number;
  text: string;
  event_date: string;
  language: NoteLang;
  remind_days: number;
  source: "bot" | "panel";
  voice: number;
  scenarios_stale: number;
  soon_sent_for: string | null;
  today_sent_for: string | null;
  created_at: string;
  updated_at: string;
};

export type ScenarioRow = {
  id: number;
  source: string;
  note_id: number | null;
  hit_id: number | null;
  digest_id: number | null;
  based_on: string;
  title: string;
  hook: string;
  shots: string;
  voiceover: string;
  duration_sec: number;
  platforms: string;
  status: ScenarioStatus;
  model: string;
  created_at: string;
  updated_at: string;
};

type JobRow = { id: number; note_id: number; replace_new: number; requested_by: number | null; created_at: string; started_at: string | null };

const SERVICE = { id: null, name: "Сервис" };
const short = (s: string, n = 60) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const fail = (e: unknown): never => {
  if (e instanceof NoteError) throw new UserError(e.message);
  throw e;
};

export function getNote(ctx: Ctx, id: number): NoteRow | undefined {
  return ctx.db.prepare("SELECT * FROM notes WHERE id = ?").get(id) as NoteRow | undefined;
}

/** Заметку видят все вошедшие; нет такой — 404. */
function noteOr404(ctx: Ctx, id: number): NoteRow {
  const n = getNote(ctx, id);
  if (!n) throw new UserError("Заметка не найдена", "not_found", 404);
  return n;
}

function editable(ctx: Ctx, actor: PersonRow, id: number): NoteRow {
  const n = noteOr404(ctx, id);
  if (!canEditNote(personOf(actor), { authorId: n.author_id })) throw new UserError("Править Заметку может её автор или Админ", "forbidden", 403);
  return n;
}

// ---------- создать, править, удалить

export type NewNote = { text: unknown; day: unknown; language?: unknown; remindDays?: unknown; source: "bot" | "panel"; voice?: boolean };

export function createNote(ctx: Ctx, author: PersonRow, o: NewNote, ip?: string): NoteRow {
  let text: string, day: string, remind: number;
  try {
    text = normalizeNoteText(o.text);
    day = normalizeEventDay(o.day, ctx.now());
    remind = o.remindDays === undefined ? NOTE_LIMITS.remindDefault : normalizeRemindDays(o.remindDays);
  } catch (e) {
    return fail(e);
  }
  const lang: NoteLang = NOTE_LANGS.includes(o.language as NoteLang) ? (o.language as NoteLang) : "ru";
  const now = iso(ctx.now());
  ctx.db.exec("BEGIN");
  let id: number;
  try {
    id = Number(
      ctx.db
        .prepare(`INSERT INTO notes (author_id, text, event_date, language, remind_days, source, voice, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(author.id, text, day, lang, remind, o.source, o.voice ? 1 : 0, now, now).lastInsertRowid,
    );
    enqueueScenarios(ctx, id, { by: author.id });
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  audit(ctx, actorOf(author, ip), "note_created", `Заметка №${id} на ${fmtDay(day)}: «${short(text)}»${o.voice ? " (голосом)" : ""}`);
  return getNote(ctx, id)!;
}

export function updateNote(ctx: Ctx, actor: PersonRow, id: number, input: { text?: unknown; day?: unknown; remindDays?: unknown; language?: unknown }, ip?: string): NoteRow {
  const n = editable(ctx, actor, id);
  const next = { text: n.text, day: n.event_date, remind: n.remind_days, lang: n.language };
  try {
    if (input.text !== undefined) next.text = normalizeNoteText(input.text);
    if (input.day !== undefined) next.day = normalizeEventDay(input.day, ctx.now());
    if (input.remindDays !== undefined) next.remind = normalizeRemindDays(input.remindDays);
  } catch (e) {
    return fail(e);
  }
  if (input.language !== undefined && NOTE_LANGS.includes(input.language as NoteLang)) next.lang = input.language as NoteLang;
  const changed: string[] = [];
  if (next.text !== n.text) changed.push("текст");
  if (next.day !== n.event_date) changed.push(`дата ${fmtDay(n.event_date)} → ${fmtDay(next.day)}`);
  if (next.remind !== n.remind_days) changed.push(`напомнить за ${n.remind_days} → ${next.remind} дн.`);
  if (next.lang !== n.language) changed.push(`язык ${NOTE_LANG_LABEL[n.language]} → ${NOTE_LANG_LABEL[next.lang]}`);
  if (!changed.length) return n;
  // Сценарии писались под прежний текст или дату — панель предложит переписать.
  const hasScenarios = !!ctx.db.prepare("SELECT 1 FROM scenarios WHERE note_id = ? LIMIT 1").get(n.id);
  const stale = hasScenarios && (next.text !== n.text || next.day !== n.event_date || next.lang !== n.language) ? 1 : n.scenarios_stale;
  ctx.db
    .prepare("UPDATE notes SET text = ?, event_date = ?, remind_days = ?, language = ?, scenarios_stale = ?, updated_at = ? WHERE id = ?")
    .run(next.text, next.day, next.remind, next.lang, stale, iso(ctx.now()), n.id);
  audit(ctx, actorOf(actor, ip), "note_updated", `Заметка №${n.id} «${short(next.text)}»: ${changed.join(", ")}`);
  return getNote(ctx, n.id)!;
}

export function deleteNote(ctx: Ctx, actor: PersonRow, id: number, ip?: string): void {
  const n = editable(ctx, actor, id);
  ctx.db.prepare("DELETE FROM notes WHERE id = ?").run(n.id); // Сценарии — каскадом, у Видео note_id → NULL
  audit(ctx, actorOf(actor, ip), "note_deleted", `Заметка №${n.id} на ${fmtDay(n.event_date)} удалена: «${short(n.text)}»`);
}

// ---------- разбор: текст или голос → дата и суть

/** Разобрать текст Заметки ИИ. Ошибка ИИ — понятный текст. */
export async function parseText(ctx: Ctx, raw: string): Promise<ParsedNote> {
  const s = raw.trim();
  if (!s) throw new UserError("Напиши или надиктуй, что за событие");
  if (s.length > NOTE_LIMITS.text) throw new UserError(`Заметка — не длиннее ${NOTE_LIMITS.text} символов`);
  ctx.secrets.reload();
  try {
    return await parseNote(ctx, s);
  } catch (e) {
    if (e instanceof TextsError) throw new UserError(`ИИ не разобрал Заметку: ${e.message}`);
    throw e;
  }
}

/** Голос → текст (gpt-transcribe, ru и kk). Файл удаляется сразу после расшифровки. */
export async function transcribeVoice(ctx: Ctx, file: string, as: { name: string; mime: string }): Promise<string> {
  ctx.secrets.reload();
  try {
    const t = await transcribe(ctx, file, getSection(ctx, "models").transcribe, as);
    if (!t.text.trim()) throw new UserError("В записи не слышно слов — попробуй ещё раз");
    return t.text.trim();
  } catch (e) {
    if (e instanceof TextsError) throw new UserError(`Голос не расшифрован: ${e.message}`);
    throw e;
  } finally {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* файл локального Bot API может быть чужим — его чистит сам Bot API */
    }
  }
}

const VOICE_MIME: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "mp4", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-m4a": "m4a" };
export const VOICE_MAX_BYTES = 8 * 1024 * 1024;

/** Запись из браузера (🎤 в панели): base64 → временный файл → расшифровка → разбор. */
export async function parseVoiceUpload(ctx: Ctx, base64: unknown, mimeIn: unknown): Promise<ParsedNote & { heard: string }> {
  const mime = String(mimeIn ?? "").split(";")[0]!.trim().toLowerCase();
  const ext = VOICE_MIME[mime];
  if (!ext) throw new UserError("Браузер прислал запись в незнакомом виде — попробуй другой браузер");
  const bytes = Buffer.from(String(base64 ?? ""), "base64");
  if (bytes.length < 200) throw new UserError("Запись пустая — подержи кнопку подольше");
  if (bytes.length > VOICE_MAX_BYTES) throw new UserError("Запись слишком длинная — до 3 минут");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-voice-"));
  const file = path.join(dir, `voice.${ext}`);
  fs.writeFileSync(file, bytes);
  try {
    const heard = await transcribeVoice(ctx, file, { name: `voice.${ext}`, mime });
    return { ...(await parseText(ctx, heard)), heard };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- Сценарии: очередь работника

export function enqueueScenarios(ctx: Ctx, noteId: number, o: { replace?: boolean; by?: number | null } = {}): void {
  if (ctx.db.prepare("SELECT 1 FROM scenario_jobs WHERE note_id = ? AND done_at IS NULL").get(noteId)) {
    throw new UserError("Сценарии уже пишутся — подожди минуту-две");
  }
  ctx.db.prepare("INSERT INTO scenario_jobs (note_id, replace_new, requested_by, created_at) VALUES (?, ?, ?, ?)").run(noteId, o.replace ? 1 : 0, o.by ?? null, iso(ctx.now()));
}

/** «Ещё сценарии» — 3 новых к имеющимся. */
export function moreScenarios(ctx: Ctx, actor: PersonRow, id: number, ip?: string): void {
  const n = noteOr404(ctx, id);
  enqueueScenarios(ctx, n.id, { by: actor.id });
  audit(ctx, actorOf(actor, ip), "scenarios_more", `Заметка №${n.id}: «Ещё сценарии»`);
}

/** После правки: «Переписать» — новые 3 вместо «Новых» (взятые в работу, снятые и «Не подходит» остаются) или «Оставить». */
export function staleAnswer(ctx: Ctx, actor: PersonRow, id: number, rewrite: boolean, ip?: string): void {
  const n = editable(ctx, actor, id);
  if (rewrite) enqueueScenarios(ctx, n.id, { replace: true, by: actor.id });
  ctx.db.prepare("UPDATE notes SET scenarios_stale = 0 WHERE id = ?").run(n.id);
  audit(ctx, actorOf(actor, ip), "scenarios_stale", `Заметка №${n.id}: Сценарии ${rewrite ? "переписать" : "оставить"} после правки`);
}

export function setScenarioStatus(ctx: Ctx, actor: PersonRow, id: number, status: unknown, ip?: string): void {
  if (!SCENARIO_STATUSES.includes(status as ScenarioStatus)) throw new UserError("Неизвестный статус Сценария");
  const s = ctx.db.prepare("SELECT * FROM scenarios WHERE id = ?").get(id) as ScenarioRow | undefined;
  if (!s) throw new UserError("Сценарий не найден", "not_found", 404);
  if (s.source !== "note" && actor.role !== "admin") throw new UserError("Сценарий не найден", "not_found", 404);
  if (s.status === status) return;
  ctx.db.prepare("UPDATE scenarios SET status = ?, updated_at = ? WHERE id = ?").run(status as ScenarioStatus, iso(ctx.now()), s.id);
  audit(ctx, actorOf(actor, ip), "scenario_status", `Сценарий «${short(s.title)}»: ${SCENARIO_STATUS_LABEL[s.status]} → ${SCENARIO_STATUS_LABEL[status as ScenarioStatus]}`);
}

export function resetStaleScenarioJobs(ctx: Ctx): number {
  return Number(ctx.db.prepare("UPDATE scenario_jobs SET started_at = NULL WHERE done_at IS NULL AND started_at IS NOT NULL").run().changes);
}

/** Взять следующую задачу и выполнить. false — очередь пуста. */
export async function runNextScenarioJob(ctx: Ctx): Promise<boolean> {
  const job = ctx.db.prepare("SELECT * FROM scenario_jobs WHERE done_at IS NULL AND started_at IS NULL ORDER BY id LIMIT 1").get() as JobRow | undefined;
  if (!job) return false;
  ctx.db.prepare("UPDATE scenario_jobs SET started_at = ? WHERE id = ?").run(iso(ctx.now()), job.id);
  let error: string | null = null;
  try {
    await runScenarioJob(ctx, job);
  } catch (e) {
    error = e instanceof TextsError || e instanceof UserError || e instanceof NoteError ? e.message : `сбой: ${(e as Error).message}`;
    ctx.log(`Сценарии Заметки №${job.note_id}: ${error}`);
    audit(ctx, SERVICE, "scenarios_error", `Сценарии Заметки №${job.note_id} не написаны: ${error}`);
  }
  ctx.db.prepare("UPDATE scenario_jobs SET done_at = ?, error = ? WHERE id = ?").run(iso(ctx.now()), error, job.id);
  return true;
}

/** «Не подходит»: последние 20 из всех источников — ИИ не повторяет их подачу. */
export const rejectedIdeas = (ctx: Ctx) =>
  ctx.db.prepare("SELECT title, hook FROM scenarios WHERE status = 'rejected' ORDER BY updated_at DESC LIMIT 20").all() as { title: string; hook: string }[];

/** Чужой ролик, на который опирается Сценарий Подборки. Копия: сам выпуск через год удалится. */
export type ScenarioRef = { id: number; source: string; url: string; title: string };

/** Записать Сценарии к Заметке, Нашему хиту (тикет 47) или выпуску Подборки (тикет 41; refs — ролики по порядку номеров). */
export function putScenarios(ctx: Ctx, to: { noteId: number } | { hitId: number } | { digestId: number; refs: ScenarioRef[] }, list: Scenario[], model: string): void {
  const now = iso(ctx.now());
  const source = "noteId" in to ? "note" : "hitId" in to ? "hit" : "digest";
  const ids = [("noteId" in to && to.noteId) || null, ("hitId" in to && to.hitId) || null, ("digestId" in to && to.digestId) || null];
  const refs = "refs" in to ? to.refs : [];
  const put = ctx.db.prepare(
    `INSERT INTO scenarios (source, note_id, hit_id, digest_id, based_on, title, hook, shots, voiceover, duration_sec, platforms, model, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const basedOn = (s: Scenario) => JSON.stringify((s.basedOn ?? []).flatMap((n) => refs[n - 1] ?? []));
  for (const s of list) put.run(source, ...ids, basedOn(s), s.title, s.hook, JSON.stringify(s.shots), s.voiceover, s.durationSec, JSON.stringify(s.platforms), model, now, now);
}

async function runScenarioJob(ctx: Ctx, job: JobRow): Promise<void> {
  const n = getNote(ctx, job.note_id);
  if (!n) return; // Заметку удалили
  ctx.secrets.reload();
  const keep = (r: ScenarioRow) => !(job.replace_new && r.status === "new");
  const mine = (ctx.db.prepare("SELECT * FROM scenarios WHERE note_id = ? ORDER BY id").all(n.id) as ScenarioRow[]).filter(keep);
  const rejected = rejectedIdeas(ctx);
  const first = !ctx.db.prepare("SELECT 1 FROM scenarios WHERE note_id = ? LIMIT 1").get(n.id);
  const { scenarios, model } = await writeScenarios(ctx, {
    note: { text: n.text, day: n.event_date, language: n.language },
    today: localDay(ctx.now()),
    existing: mine.filter((r) => r.status !== "rejected").map((r) => ({ title: r.title, hook: r.hook })),
    rejected,
  });
  if (!getNote(ctx, n.id)) return;
  ctx.db.exec("BEGIN");
  try {
    if (job.replace_new) ctx.db.prepare("DELETE FROM scenarios WHERE note_id = ? AND status = 'new'").run(n.id);
    putScenarios(ctx, { noteId: n.id }, scenarios, model);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  audit(ctx, SERVICE, "scenarios_written", `Заметка №${n.id}: ${scenarios.length} Сценария (${model})`);
  // Заметка из бота — автору ссылка на Сценарии там же, в боте.
  if (first && n.source === "bot") {
    const author = getPerson(ctx, n.author_id);
    if (author?.telegram_id) {
      await ctx.telegram.sendMessage(author.telegram_id,
        `🎬 ${scenarios.length} Сценария к Заметке «${short(n.text)}» готовы:\n${scenarios.map((s, i) => `${i + 1}. ${s.title}`).join("\n")}\n\nОткрыть: ${noteUrl(ctx, n.id)}`);
    }
  }
}

export const noteUrl = (ctx: Ctx, id: number) => `${ctx.config.publicUrl}/ideas/notes/${id}`;

// ---------- напоминания (работник, раз в минуту)

/** Кому: автор и все Админы, без повторов. */
function recipients(ctx: Ctx, n: NoteRow) {
  const people = activePeople(ctx);
  return people.filter((p) => p.role === "admin" || p.id === n.author_id);
}

const videoCount = (ctx: Ctx, noteId: number) => (ctx.db.prepare("SELECT COUNT(*) AS c FROM videos WHERE note_id = ?").get(noteId) as { c: number }).c;

/**
 * «Пора снимать» — за N дней в 10:00 (если это время уже прошло — сразу, но после Сценариев, не дольше 10 минут ожидания);
 * в день события в 09:00 — «Видео уже есть?», если к Заметке не привязано Видео.
 */
export async function noteReminders(ctx: Ctx): Promise<string[]> {
  const now = ctx.now();
  const today = localDay(now);
  const out: string[] = [];
  const rows = ctx.db.prepare("SELECT * FROM notes WHERE event_date >= ? ORDER BY event_date, id").all(today) as NoteRow[];
  for (const n of rows) {
    const videos = videoCount(ctx, n.id);
    const isToday = n.event_date === today;
    const key = remindKey(n.event_date, n.remind_days);
    if (isToday && n.today_sent_for !== n.event_date && now.getTime() >= atLocal(today, TODAY_HOUR).getTime()) {
      // В день события «Пора снимать» уже не нужно — только «Видео уже есть?».
      ctx.db.prepare("UPDATE notes SET today_sent_for = ?, soon_sent_for = ? WHERE id = ?").run(n.event_date, key, n.id);
      if (videos > 0) continue;
      await deliver(ctx, recipients(ctx, n), {
        kind: "note_today",
        title: `Сегодня: ${short(n.text, 80)}`,
        body: "Видео к этой Заметке ещё нет — уже сняли? Привяжи его при загрузке («К Заметке?») или в карточке Видео.",
        icon: "📅",
        ref: String(n.id),
      });
      out.push(`в день события — Заметка №${n.id}`);
      continue;
    }
    if (n.soon_sent_for === key || isToday) continue;
    if (now.getTime() < remindAt(n.event_date, n.remind_days).getTime()) continue;
    // Событие ближе N дней — напоминание сразу, но вместе со Сценариями: ждём их не дольше 10 минут.
    const pending = ctx.db.prepare("SELECT created_at FROM scenario_jobs WHERE note_id = ? AND done_at IS NULL ORDER BY id LIMIT 1").get(n.id) as { created_at: string } | undefined;
    if (pending && now.getTime() - Date.parse(pending.created_at) < SCENARIO_WAIT_MS) continue;
    ctx.db.prepare("UPDATE notes SET soon_sent_for = ? WHERE id = ?").run(key, n.id);
    const count = (ctx.db.prepare("SELECT COUNT(*) AS c FROM scenarios WHERE note_id = ? AND status <> 'rejected'").get(n.id) as { c: number }).c;
    await deliver(ctx, recipients(ctx, n), {
      kind: "note_soon",
      title: `Пора снимать: ${short(n.text, 80)}`,
      body: `Событие ${fmtDay(n.event_date)}, ${weekday(n.event_date)} — ${untilLabel(n.event_date, now)}.${count ? ` Сценариев: ${count}.` : ""}${videos ? ` Видео уже есть: ${videos}.` : ""}`,
      icon: "🎬",
      ref: String(n.id),
    });
    out.push(`«Пора снимать» — Заметка №${n.id}`);
  }
  return out;
}

/** Хранение: прошедшие больше года назад Заметки без Видео удаляются (раз в час). */
export function cleanupNotes(ctx: Ctx): number {
  const edge = addDays(localDay(ctx.now()), -365);
  const rows = ctx.db.prepare("SELECT id, event_date FROM notes WHERE event_date < ?").all(edge) as { id: number; event_date: string }[];
  let n = 0;
  for (const r of rows) {
    if (!expired(r.event_date, ctx.now(), videoCount(ctx, r.id))) continue;
    ctx.db.prepare("DELETE FROM notes WHERE id = ?").run(r.id);
    n++;
  }
  // Брошенные черновики бота старше суток.
  ctx.db.prepare("DELETE FROM note_drafts WHERE created_at < ?").run(iso(new Date(ctx.now().getTime() - 86_400_000)));
  return n;
}

// ---------- привязка Видео

/** Заметки для шага «К Заметке?»: событие сегодня или в ближайшие 14 дней. */
export function upcomingNotes(ctx: Ctx, days = LINK_WINDOW_DAYS): { id: number; day: string; label: string; text: string }[] {
  const today = localDay(ctx.now());
  const rows = ctx.db.prepare("SELECT * FROM notes WHERE event_date >= ? AND event_date <= ? ORDER BY event_date, id").all(today, addDays(today, days)) as NoteRow[];
  return rows.map((n) => ({ id: n.id, day: n.event_date, label: `${fmtDay(n.event_date)} · ${short(n.text, 40)}`, text: n.text }));
}

/** Привязать Видео к Заметке или отвязать (noteId = null). Кто видит Видео и может его править — автор или Админ. */
export function linkVideo(ctx: Ctx, actor: PersonRow, videoId: number, noteId: number | null, ip?: string): void {
  const v = visibleVideo(ctx, actor, videoId);
  if (actor.role !== "admin" && v.author_id !== actor.id) throw new UserError("Привязать Видео к Заметке может автор Видео или Админ", "forbidden", 403);
  const n = noteId === null ? null : noteOr404(ctx, noteId);
  const was = (ctx.db.prepare("SELECT note_id FROM videos WHERE id = ?").get(v.id) as { note_id: number | null }).note_id;
  if ((n?.id ?? null) === was) return;
  ctx.db.prepare("UPDATE videos SET note_id = ?, updated_at = ? WHERE id = ?").run(n?.id ?? null, iso(ctx.now()), v.id);
  audit(ctx, actorOf(actor, ip), "video_note",
    n ? `Видео №${v.id} «${v.title}» привязано к Заметке №${n.id} (${fmtDay(n.event_date)})` : `Видео №${v.id} «${v.title}» отвязано от Заметки №${was}`);
}

/** Заметка Видео — подсказка Текстам публикации. */
export function noteForVideo(ctx: Ctx, videoId: number): { id: number; text: string; day: string } | null {
  const r = ctx.db.prepare("SELECT n.id, n.text, n.event_date FROM videos v JOIN notes n ON n.id = v.note_id WHERE v.id = ?").get(videoId) as
    | { id: number; text: string; event_date: string }
    | undefined;
  return r ? { id: r.id, text: r.text, day: r.event_date } : null;
}

/** Для карточки Видео: привязанная Заметка и выбор (ближайшие + сама привязанная). */
export function videoNoteView(ctx: Ctx, viewer: PersonRow, v: { id: number; author_id: number }) {
  const linked = noteForVideo(ctx, v.id);
  const choices = upcomingNotes(ctx);
  if (linked && !choices.some((c) => c.id === linked.id)) choices.unshift({ id: linked.id, day: linked.day, label: `${fmtDay(linked.day)} · ${short(linked.text, 40)}`, text: linked.text });
  return {
    linked: linked ? { ...linked, dayLabel: fmtDay(linked.day, ctx.now()), until: untilLabel(linked.day, ctx.now()) } : null,
    choices: choices.map((c) => ({ id: c.id, label: c.label })),
    canChange: viewer.role === "admin" || v.author_id === viewer.id,
  };
}

// ---------- для панели

function names(ctx: Ctx): Map<number, { name: string; role: string }> {
  const rows = ctx.db.prepare("SELECT id, display_name, role FROM people").all() as { id: number; display_name: string; role: string }[];
  return new Map(rows.map((r) => [r.id, { name: r.display_name, role: r.role }]));
}

const authorLabel = (who: Map<number, { name: string; role: string }>, id: number) => {
  const p = who.get(id);
  return p ? (p.role === "operator" ? `${p.name} · Оператор` : p.name) : "—";
};

function card(ctx: Ctx, n: NoteRow, who: ReturnType<typeof names>) {
  const now = ctx.now();
  const c = ctx.db.prepare("SELECT COUNT(*) AS c FROM scenarios WHERE note_id = ? AND status <> 'rejected'").get(n.id) as { c: number };
  const writing = !!ctx.db.prepare("SELECT 1 FROM scenario_jobs WHERE note_id = ? AND done_at IS NULL").get(n.id);
  const days = daysUntil(n.event_date, now);
  return {
    id: n.id,
    text: n.text,
    day: n.event_date,
    dayNum: n.event_date.slice(8, 10),
    month: monthShort(n.event_date),
    weekday: weekday(n.event_date),
    dayLabel: fmtDay(n.event_date, now),
    until: untilLabel(n.event_date, now),
    daysUntil: days,
    status: noteStatus(n.event_date, now),
    language: n.language,
    remindDays: n.remind_days,
    authorId: n.author_id,
    author: authorLabel(who, n.author_id),
    scenarios: c.c,
    writing,
    videos: videoCount(ctx, n.id),
    voice: n.voice === 1,
  };
}

/** Группа в списке «Впереди»: эта неделя, следующая, дальше — месяцами. */
function groupOf(day: string, now: Date): string {
  const d = daysUntil(day, now);
  const wd = (new Date(`${localDay(now)}T00:00:00Z`).getUTCDay() + 6) % 7; // пн = 0
  if (d <= 6 - wd) return "Эта неделя";
  if (d <= 13 - wd) return "Следующая неделя";
  const m = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"][+day.slice(5, 7) - 1]!;
  return day.slice(0, 4) === localDay(now).slice(0, 4) ? m : `${m} ${day.slice(0, 4)}`;
}

export function listNotes(ctx: Ctx, viewer: PersonRow, tab: "ahead" | "archive") {
  const today = localDay(ctx.now());
  const rows = (tab === "ahead"
    ? ctx.db.prepare("SELECT * FROM notes WHERE event_date >= ? ORDER BY event_date, id").all(today)
    : ctx.db.prepare("SELECT * FROM notes WHERE event_date < ? ORDER BY event_date DESC, id DESC LIMIT 200").all(today)) as NoteRow[];
  const who = names(ctx);
  const items = rows.map((n) => {
    const c = card(ctx, n, who);
    const keepUntil = c.videos ? null : fmtDay(addDays(n.event_date, 365), new Date(0));
    return { ...c, group: tab === "ahead" ? groupOf(n.event_date, ctx.now()) : `${["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"][+n.event_date.slice(5, 7) - 1]} ${n.event_date.slice(0, 4)}`, keepUntil };
  });
  const ahead = (ctx.db.prepare("SELECT COUNT(*) AS c FROM notes WHERE event_date >= ?").get(today) as { c: number }).c;
  return { items, ahead, me: { id: viewer.id, role: viewer.role } };
}

/** Сценарий для панели: одинаковый у Заметок, Наших хитов и Подборки (basedOn — только у неё). */
export function scenarioItem(s: ScenarioRow) {
  const sc: Scenario = { title: s.title, hook: s.hook, shots: JSON.parse(s.shots), voiceover: s.voiceover, durationSec: s.duration_sec, platforms: JSON.parse(s.platforms) as Platform[] };
  return {
    id: s.id,
    ...sc,
    platformNames: PLATFORMS.filter((p) => sc.platforms.includes(p)).map((p) => PLATFORM_NAMES[p]),
    status: s.status,
    model: s.model,
    basedOn: JSON.parse(s.based_on) as ScenarioRef[],
    copy: scenarioText(sc),
  };
}

export function noteView(ctx: Ctx, viewer: PersonRow, id: number) {
  const n = noteOr404(ctx, id);
  const who = names(ctx);
  const scen = ctx.db.prepare("SELECT * FROM scenarios WHERE note_id = ? ORDER BY id").all(n.id) as ScenarioRow[];
  const job = ctx.db.prepare("SELECT error, done_at FROM scenario_jobs WHERE note_id = ? ORDER BY id DESC LIMIT 1").get(n.id) as { error: string | null; done_at: string | null } | undefined;
  const vids = ctx.db.prepare("SELECT id, title, status, author_id FROM videos WHERE note_id = ? ORDER BY id DESC").all(n.id) as { id: number; title: string; status: keyof typeof VIDEO_STATUS_LABEL; author_id: number }[];
  const thumbs = thumbsOf(ctx, vids.map((v) => v.id));
  const me = personOf(viewer);
  const remindOn = remindAt(n.event_date, n.remind_days);
  return {
    ...card(ctx, n, who),
    remindOn: fmtDay(localDay(remindOn), ctx.now()),
    remindPassed: remindOn.getTime() <= ctx.now().getTime(),
    stale: n.scenarios_stale === 1,
    source: n.source,
    createdAt: n.created_at,
    lastError: job?.done_at && job.error ? job.error : null,
    model: getSection(ctx, "models").scenarios,
    scenarioList: scen.map(scenarioItem),
    videoList: vids.map((v) => ({
      id: v.id,
      title: v.title,
      status: v.status,
      statusLabel: VIDEO_STATUS_LABEL[v.status] ?? v.status,
      author: authorLabel(who, v.author_id),
      thumb: thumbs.get(v.id) ?? null,
      // Оператор видит только свои Видео (как на доске) — чужие без ссылки.
      open: viewer.role === "admin" || v.author_id === viewer.id,
    })),
    can: { edit: canEditNote(me, { authorId: n.author_id }) },
    statusLabel: NOTE_STATUS_LABEL[noteStatus(n.event_date, ctx.now())],
  };
}
