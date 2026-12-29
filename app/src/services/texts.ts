// Тексты публикации (тикет 28): очередь работника, расшифровка, тексты по Площадкам, «Переписать ИИ»,
// смена языка, ручная правка, «Ошибка текстов» и «Повторить».
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { timeLabel } from "../domain/intake.ts";
import { PLATFORM_NAMES, type Lang } from "../domain/settings.ts";
import {
  LANG_SHORT,
  TextsError,
  canEditTexts,
  canRetryTexts,
  composePost,
  langFor,
  normalizeEditTags,
  partsFromAi,
  postProblem,
  sortPlatforms,
  type PostParts,
  type TextsRequest,
} from "../domain/texts.ts";
import { PLATFORMS, type Platform } from "../domain/types.ts";
import { FINAL_VIDEO_STATUSES, moveVideo, statusAfterTexts } from "../domain/video.ts";
import { schedulePublications, textLocked } from "./publications.ts";
import { TRANSCRIBE_MAX_BYTES, transcribe, writeTexts } from "./ai.ts";
import { noteForVideo } from "./notes.ts";
import { audit } from "./audit.ts";
import { iso, type Ctx } from "./context.ts";
import { UserError, actorOf, getPerson, notifyAdmins, type PersonRow } from "./people.ts";
import { getSection } from "./settings.ts";
import { currentFile, getVideo, notifyPerson, personOf, visibleVideo, type VideoRow } from "./videos.ts";
import { announceWaiting } from "./approval.ts";

type TextRow = {
  video_id: number;
  platform: Platform;
  language: Lang;
  title: string;
  body: string;
  signature: string;
  hashtags: string;
  model: string;
  edited_by: string | null;
  updated_at: string;
  file_version: number | null;
  accepted_version: number | null;
};
type JobRow = {
  id: number;
  video_id: number;
  platform: Platform | null;
  rewrite: number;
  requested_by: number | null;
  created_at: string;
  started_at: string | null;
  done_at: string | null;
  error: string | null;
  /** Версия файла, по которой задача пишет тексты (тикет 51). */
  file_version: number | null;
};
type VideoTexts = VideoRow & { transcript: string | null; transcript_version: number | null; transcript_langs: string; texts_error: string | null };

const SERVICE = { id: null, name: "Сервис" };

export const platformsOf = (v: VideoRow): Platform[] => {
  try {
    const a = JSON.parse(v.platforms);
    return PLATFORMS.filter((p) => Array.isArray(a) && a.includes(p));
  } catch {
    return [];
  }
};

/** Поставить задачу работнику. Одна открытая задача на Видео и Площадку. */
export function enqueueTexts(ctx: Ctx, videoId: number, o: { platform?: Platform | null; rewrite?: boolean; by?: number | null } = {}): void {
  const open = ctx.db
    .prepare("SELECT platform FROM text_jobs WHERE video_id = ? AND done_at IS NULL")
    .all(videoId) as { platform: string | null }[];
  if (open.some((j) => j.platform === null || j.platform === (o.platform ?? null))) {
    throw new UserError("Тексты этого Видео уже пишутся — подождите минуту");
  }
  ctx.db
    .prepare("INSERT INTO text_jobs (video_id, platform, rewrite, requested_by, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(videoId, o.platform ?? null, o.rewrite ? 1 : 0, o.by ?? null, iso(ctx.now()));
}

// ---------- работник

/** Задачи, начатые до перезапуска работника и не законченные, — снова в очередь. */
export function resetStaleJobs(ctx: Ctx): number {
  return Number(ctx.db.prepare("UPDATE text_jobs SET started_at = NULL WHERE done_at IS NULL AND started_at IS NOT NULL").run().changes);
}

/** Видео в «Готовятся тексты» без открытой задачи (например, загруженные до Части 4) — в очередь. */
export function enqueueOrphans(ctx: Ctx): number {
  const ids = ctx.db
    .prepare(
      `SELECT id FROM videos v WHERE status = 'texts_pending'
         AND NOT EXISTS (SELECT 1 FROM text_jobs j WHERE j.video_id = v.id AND j.done_at IS NULL) ORDER BY id`,
    )
    .all() as { id: number }[];
  for (const { id } of ids) enqueueTexts(ctx, id);
  return ids.length;
}

/** Взять следующую задачу и выполнить. Возвращает false, если очередь пуста. */
export async function runNextTextJob(ctx: Ctx): Promise<boolean> {
  const job = ctx.db.prepare("SELECT * FROM text_jobs WHERE done_at IS NULL AND started_at IS NULL ORDER BY id LIMIT 1").get() as JobRow | undefined;
  if (!job) return false;
  job.file_version = currentFile(ctx, job.video_id)?.version ?? null;
  ctx.db.prepare("UPDATE text_jobs SET started_at = ?, file_version = ? WHERE id = ?").run(iso(ctx.now()), job.file_version, job.id);
  let error: string | null = null;
  try {
    error = await runJob(ctx, job);
  } catch (e) {
    // Пока задача шла, файл заменили: её ответ или ошибка — про прежний файл. Задача остаётся открытой и начнётся заново.
    const v = getVideo(ctx, job.video_id);
    if (v && !FINAL_VIDEO_STATUSES.includes(v.status) && fileReplaced(ctx, job)) {
      ctx.db.prepare("UPDATE text_jobs SET started_at = NULL WHERE id = ?").run(job.id);
      ctx.log(`тексты Видео №${job.video_id}: файл заменён, пишем заново по новой версии`);
      return true;
    }
    error = e instanceof TextsError || e instanceof UserError ? e.message : `сбой: ${(e as Error).message}`;
    ctx.log(`тексты Видео №${job.video_id}: ${error}`);
    await jobFailed(ctx, job, error);
  }
  ctx.db.prepare("UPDATE text_jobs SET done_at = ?, error = ? WHERE id = ?").run(iso(ctx.now()), error, job.id);
  return true;
}

const fileReplaced = (ctx: Ctx, job: JobRow) => (currentFile(ctx, job.video_id)?.version ?? null) !== job.file_version;
const assertSameFile = (ctx: Ctx, job: JobRow) => {
  if (fileReplaced(ctx, job)) throw new TextsError("Файл заменили, пока писались тексты");
};

/** Публикация вышла (или выходит), пока ИИ писал: в карточке остаётся тот текст, с которым она ушла (тикет 52). */
const lockedNote = (platforms: Platform[]) =>
  `${platforms.map((p) => PLATFORM_NAMES[p]).join(", ")}: Публикация уже выходит или вышла, текст остался прежним`;

/** Возвращает причину, если тексты части Площадок не сохранены: их Публикации уже выходят или вышли. */
async function runJob(ctx: Ctx, job: JobRow): Promise<string | null> {
  const v = getVideo(ctx, job.video_id) as VideoTexts | undefined;
  if (!v) return null; // Видео удалили
  const chosen = platformsOf(v);
  const wanted = job.platform ? chosen.filter((p) => p === job.platform) : chosen;
  if (wanted.length === 0) throw new TextsError("У Видео не выбрано ни одной Площадки");
  const targets = wanted.filter((p) => !textLocked(ctx, v.id, p));
  if (targets.length === 0) throw new TextsError(lockedNote(wanted)); // не платим ИИ за тексты, которые некуда сохранить
  ctx.secrets.reload(); // ключ могли ввести в панели после запуска работника
  const models = getSection(ctx, "models");
  const tr = await ensureTranscript(ctx, v, models.transcribe);
  assertSameFile(ctx, job); // не платим ИИ за тексты по прежнему файлу
  const settings = getSection(ctx, "platforms");
  const old = new Map(textRows(ctx, v.id).map((r) => [r.platform, r]));
  const req: TextsRequest = {
    transcript: tr,
    comment: v.comment,
    platforms: targets.map((p) => ({
      platform: p,
      language: langFor(p, v.language, settings),
      instruction: settings[p].instruction,
      fixedHashtags: settings[p].hashtags,
      signature: settings[p].signature,
    })),
    note: noteForVideo(ctx, v.id) ?? undefined,
    previous: job.rewrite ? Object.fromEntries(targets.flatMap((p) => (old.get(p) ? [[p, old.get(p)!.body]] : []))) : undefined,
  };
  const result = await writeTexts(ctx, models.texts, req);
  const now = iso(ctx.now());
  // Проверки и запись — под одной блокировкой: замена файла (служба «веб») и начало выхода встанут либо до, либо после.
  ctx.db.exec("BEGIN IMMEDIATE");
  let still: VideoRow | undefined;
  let saved: Platform[] = [];
  try {
    still = getVideo(ctx, v.id);
    if (!still) {
      ctx.db.exec("COMMIT");
      return null;
    }
    assertSameFile(ctx, job);
    saved = targets.filter((p) => !textLocked(ctx, v.id, p));
    if (saved.length === 0) throw new TextsError(lockedNote(wanted));
    const put = ctx.db.prepare(
      `INSERT INTO video_texts (video_id, platform, language, title, body, signature, hashtags, model, edited_by, updated_at, file_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT (video_id, platform) DO UPDATE SET language = excluded.language, title = excluded.title, body = excluded.body,
         signature = excluded.signature, hashtags = excluded.hashtags, model = excluded.model, edited_by = NULL, updated_at = excluded.updated_at,
         file_version = excluded.file_version, accepted_version = NULL`,
    );
    for (const p of req.platforms) {
      if (!saved.includes(p.platform)) continue;
      const parts = partsFromAi(p.platform, result.posts[p.platform]!, settings[p.platform]);
      put.run(v.id, p.platform, p.language, parts.title, parts.body, parts.signature, JSON.stringify(parts.hashtags), models.texts, now, job.file_version);
    }
    if (!job.platform) {
      // Площадки, которые сняли с Видео, — их тексты больше не нужны.
      ctx.db.prepare(`DELETE FROM video_texts WHERE video_id = ? AND platform NOT IN (${chosen.map(() => "?").join(",")})`).run(v.id, ...chosen);
    }
    let status = still.status;
    if (still.status === "texts_pending") {
      const author = getPerson(ctx, v.author_id);
      status = moveVideo(still.status, author ? statusAfterTexts(personOf(author)) : "awaiting_approval");
    }
    ctx.db
      .prepare(`UPDATE videos SET status = ?, status_at = CASE WHEN status = ? THEN status_at ELSE ? END, texts_error = NULL,
        title = CASE WHEN ? <> '' AND status = 'texts_pending' THEN ? ELSE title END, updated_at = ? WHERE id = ?`)
      .run(status, status, now, result.name, result.name, now, v.id);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  const after = getVideo(ctx, v.id)!;
  if (still.status === "texts_pending" && after.status === "approved") schedulePublications(ctx, v.id); // без Одобрения — сразу в план выхода
  const what = job.platform ? `${PLATFORM_NAMES[job.platform]}${job.rewrite ? " переписан" : ""}` : `${saved.length} ${saved.length === 1 ? "Площадка" : "Площадки"}`;
  audit(ctx, SERVICE, "texts_written", `Видео №${v.id} «${after.title}»: тексты готовы (${what}, ${models.texts})`);
  if (still.status === "texts_pending") await textsReady(ctx, after);
  const kept = wanted.filter((p) => !saved.includes(p));
  return kept.length ? lockedNote(kept) : null;
}

/** Расшифровка текущей версии файла: берётся из базы или делается заново (звук — ffmpeg, текст — OpenAI). */
async function ensureTranscript(ctx: Ctx, v: VideoTexts, model: string): Promise<string> {
  const file = currentFile(ctx, v.id);
  if (!file) throw new TextsError("Нет файла Видео");
  if (v.transcript !== null && v.transcript_version === file.version) return v.transcript;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-audio-"));
  try {
    const out = path.join(dir, `video-${v.id}.mp3`);
    let text = "";
    let langs: string[] = [];
    let a = await ctx.extractAudio(file.path, out, 64);
    if (a.ok && fs.statSync(out).size > TRANSCRIBE_MAX_BYTES) a = await ctx.extractAudio(file.path, out, 24); // длинное Видео — тише качество
    if (!a.ok && !a.noAudio) throw new TextsError(`Не удалось вытащить звук: ${a.reason}`);
    if (a.ok) {
      if (fs.statSync(out).size > TRANSCRIBE_MAX_BYTES) throw new TextsError("Видео слишком длинное для расшифровки (звук больше 25 МБ)");
      ({ text, langs } = await transcribe(ctx, out, model));
    }
    // Файл успели заменить — Расшифровка прежней версии карточке уже не нужна.
    ctx.db.prepare(`UPDATE videos SET transcript = ?, transcript_version = ?, transcript_langs = ? WHERE id = ?
      AND ? = (SELECT MAX(version) FROM video_files WHERE video_id = videos.id)`).run(text, file.version, langs.join(","), v.id, file.version);
    return text;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function jobFailed(ctx: Ctx, job: JobRow, error: string): Promise<void> {
  const v = getVideo(ctx, job.video_id);
  if (!v || v.status !== "texts_pending") return; // правка уже готовых текстов: ошибка видна в карточке
  const now = iso(ctx.now());
  ctx.db.prepare("UPDATE videos SET status = ?, status_at = ?, texts_error = ?, updated_at = ? WHERE id = ?")
    .run(moveVideo(v.status, "texts_error"), now, error, now, v.id);
  audit(ctx, SERVICE, "texts_error", `Видео №${v.id} «${v.title}»: Ошибка текстов — ${error}`);
  const title = "Ошибка текстов";
  const body = `Видео №${v.id} «${v.title}»: ${error}`;
  const author = getPerson(ctx, v.author_id);
  if (author && author.role !== "admin") await notifyPerson(ctx, author, "texts_error", title, body, "⚠️", { videoId: v.id });
  await notifyAdmins(ctx, "texts_error", title, body, "⚠️", { videoId: v.id });
}

async function textsReady(ctx: Ctx, v: VideoRow): Promise<void> {
  if (v.status === "awaiting_approval") await announceWaiting(ctx, v);
  const author = getPerson(ctx, v.author_id);
  if (!author || author.role === "admin") return; // Админ видит свои тексты в панели
  const next = v.status === "approved" ? `выход ${timeLabel(v.time_kind, v.time_at)}` : "ждёт Одобрения Админа";
  await notifyPerson(ctx, author, "texts_ready", "Тексты готовы",
    `Видео №${v.id} «${v.title}»: ${next}. Посмотреть и поправить — в карточке Видео.`, "✅", { videoId: v.id });
}

// ---------- карточка Видео

function textRows(ctx: Ctx, videoId: number): TextRow[] {
  return ctx.db.prepare("SELECT * FROM video_texts WHERE video_id = ?").all(videoId) as TextRow[];
}

const tagsOf = (r: TextRow): string[] => {
  try {
    return JSON.parse(r.hashtags);
  } catch {
    return [];
  }
};

export function textsView(ctx: Ctx, viewer: PersonRow, v: VideoRow) {
  const x = v as VideoTexts;
  const rows = new Map(textRows(ctx, v.id).map((r) => [r.platform, r]));
  const jobs = ctx.db.prepare("SELECT * FROM text_jobs WHERE video_id = ? ORDER BY id DESC LIMIT 20").all(v.id) as JobRow[];
  const pending = jobs.filter((j) => !j.done_at);
  const ref = { authorId: v.author_id, status: v.status };
  const me = personOf(viewer);
  const settings = getSection(ctx, "platforms");
  // Последняя неудачная правка по Площадке (для уже готовых текстов): показать, пока не было удачной.
  const lastError = new Map<string, string>();
  for (const j of [...jobs].reverse()) {
    if (!j.done_at) continue;
    const key = j.platform ?? "*";
    if (j.error) lastError.set(key, j.error);
    else if (key === "*") lastError.clear();
    else lastError.delete(key);
  }
  return {
    transcript: x.transcript,
    transcriptLangs: x.transcript_langs ? x.transcript_langs.split(",") : [],
    textsError: x.texts_error,
    working: pending.length > 0 || v.status === "texts_pending",
    workingAll: pending.some((j) => j.platform === null),
    rewriteError: v.status === "texts_error" ? null : lastError.get("*") ?? null,
    items: sortPlatforms(platformsOf(v)).map((p) => {
      const r = rows.get(p);
      return {
        platform: p,
        language: r?.language ?? langFor(p, v.language, settings),
        languageLabel: LANG_SHORT[r?.language ?? langFor(p, v.language, settings)],
        title: r?.title ?? "",
        body: r?.body ?? "",
        signature: r?.signature ?? "",
        hashtags: r ? tagsOf(r) : [],
        full: r ? composePost({ body: r.body, signature: r.signature, hashtags: tagsOf(r) }) : "",
        model: r?.model ?? "",
        editedBy: r?.edited_by ?? null,
        updatedAt: r?.updated_at ?? null,
        working: pending.some((j) => j.platform === null || j.platform === p),
        error: v.status === "texts_error" ? null : lastError.get(p) ?? null,
      };
    }),
    can: { edit: canEditTexts(me, ref), retry: canRetryTexts(me, ref) },
  };
}

// ---------- действия из панели

function editable(ctx: Ctx, actor: PersonRow, id: number, platform?: Platform): VideoRow {
  const v = visibleVideo(ctx, actor, id);
  const locked = (p: Platform) => textLocked(ctx, v.id, p);
  if (platform ? locked(platform) : platformsOf(v).some(locked)) {
    throw new UserError(platform ? `${PLATFORM_NAMES[platform]}: Публикация уже выходит или вышла — правка вышедшего текста в блоке Публикации` : "Часть Публикаций уже вышла — язык не сменить");
  }
  if (!canEditTexts(personOf(actor), { authorId: v.author_id, status: v.status })) {
    throw new UserError(v.status === "texts_pending" ? "Тексты ещё пишутся" : "Менять тексты этого Видео уже нельзя");
  }
  return v;
}

/** «Переписать ИИ» для одной Площадки. */
export function rewritePlatform(ctx: Ctx, actor: PersonRow, id: number, platform: Platform, ip?: string): void {
  const v = editable(ctx, actor, id, platform);
  if (!platformsOf(v).includes(platform)) throw new UserError("Эта Площадка у Видео не выбрана");
  enqueueTexts(ctx, v.id, { platform, rewrite: true, by: actor.id });
  audit(ctx, actorOf(actor, ip), "texts_rewrite", `Видео №${v.id} «${v.title}»: «Переписать ИИ» — ${PLATFORM_NAMES[platform]}`);
}

/** Сменить язык текстов для Видео и переписать все тексты. «auto» — как в Настройках Площадок. */
export function changeLanguage(ctx: Ctx, actor: PersonRow, id: number, lang: string, ip?: string): void {
  const v = editable(ctx, actor, id);
  const next = lang === "ru" || lang === "kz" || lang === "both" ? lang : lang === "auto" ? null : undefined;
  if (next === undefined) throw new UserError("Такого языка нет");
  if ((v.language ?? null) === next) return;
  enqueueTexts(ctx, v.id, { by: actor.id });
  ctx.db.prepare("UPDATE videos SET language = ?, updated_at = ? WHERE id = ?").run(next, iso(ctx.now()), v.id);
  audit(ctx, actorOf(actor, ip), "texts_language",
    `Видео №${v.id} «${v.title}»: язык текстов → ${next ? LANG_SHORT[next] : "как в Настройках Площадок"}, тексты переписываются`);
}

/** Ручная правка текста одной Площадки. */
export function editText(ctx: Ctx, actor: PersonRow, id: number, platform: Platform, input: any, ip?: string): void {
  const v = editable(ctx, actor, id, platform);
  const row = textRows(ctx, v.id).find((r) => r.platform === platform);
  if (!row) throw new UserError("Текста для этой Площадки ещё нет");
  let hashtags: string[];
  try {
    hashtags = normalizeEditTags(input?.hashtags ?? "");
  } catch (e) {
    throw new UserError((e as Error).message);
  }
  const parts: PostParts = {
    title: platform === "youtube" ? String(input?.title ?? "").trim() : "",
    body: String(input?.body ?? "").trim(),
    signature: String(input?.signature ?? "").trim(),
    hashtags,
  };
  const problem = postProblem(platform, parts);
  if (problem) throw new UserError(problem);
  ctx.db
    .prepare("UPDATE video_texts SET title = ?, body = ?, signature = ?, hashtags = ?, model = '', edited_by = ?, updated_at = ? WHERE video_id = ? AND platform = ?")
    .run(parts.title, parts.body, parts.signature, JSON.stringify(parts.hashtags), actor.display_name, iso(ctx.now()), v.id, platform);
  audit(ctx, actorOf(actor, ip), "texts_edited", `Видео №${v.id} «${v.title}»: текст ${PLATFORM_NAMES[platform]} поправлен вручную`);
}

/** «Повторить» после «Ошибки текстов». */
export function retryTexts(ctx: Ctx, actor: PersonRow, id: number, ip?: string): void {
  const v = visibleVideo(ctx, actor, id);
  if (!canRetryTexts(personOf(actor), { authorId: v.author_id, status: v.status })) throw new UserError("Повторять нечего");
  const now = iso(ctx.now());
  ctx.db.exec("BEGIN");
  try {
    ctx.db.prepare("UPDATE videos SET status = ?, status_at = ?, updated_at = ? WHERE id = ?").run(moveVideo(v.status, "texts_pending"), now, now, v.id);
    enqueueTexts(ctx, v.id, { by: actor.id });
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  audit(ctx, actorOf(actor, ip), "texts_retry", `Видео №${v.id} «${v.title}»: «Повторить» тексты`);
}
