// Публикации (тикет 30): план выхода по Площадкам, работник, автоповтор 3×10 мин, «Ошибка» и «Повторить»,
// «Ждёт подключения Площадки» и выход после переподключения, отмена, правка текста вышедшей Публикации,
// подписанные ссылки на файл на 24 ч. Перенос по Слотам и Календарь — Часть 7 (тикет 31).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { canEditPublication } from "../domain/permissions.ts";
import {
  FINAL_PUBLICATION_STATUSES, NO_DELETE_NOTE, NO_EDIT_NOTE, PUBLICATION_STATUS_LABEL, RETRY_DELAY_MS, UPDATE_LABEL, afterFailedAttempt,
  canDeletePublished, canEditPublishedTexts, movePublication, type PublicationStatus,
} from "../domain/publication.ts";
import { PLATFORM_NAMES } from "../domain/settings.ts";
import { freeSlotsAhead, localParts, moveProblem, pickPublishTime, type TimeChoice } from "../domain/slots.ts";
import { composePost, normalizeEditTags, postProblem, sortPlatforms, type PostParts } from "../domain/texts.ts";
import { PLATFORMS, type Platform } from "../domain/types.ts";
import { moveVideo } from "../domain/video.ts";
import type { PublishResult } from "../platforms/adapter.ts";
import { audit } from "./audit.ts";
import { iso, type Actor, type Ctx } from "./context.ts";
import { UserError, actorOf, getPerson, notifyAdmins, type PersonRow } from "./people.ts";
import { adapterFor, getConnection, isConnected, markExpired } from "./platforms.ts";
import { getSection } from "./settings.ts";
import { heldTexts, textOnHold } from "./text-versions.ts";
import { currentFile, getVideo, notifyPerson, personOf, visibleVideo, type FileRow, type VideoRow } from "./videos.ts";

export type PublicationRow = {
  id: number;
  video_id: number;
  platform: Platform;
  status: PublicationStatus;
  scheduled_at: string;
  next_attempt_at: string | null;
  attempts: number;
  started_at: string | null;
  external_id: string | null;
  url: string | null;
  published_at: string | null;
  error: string | null;
  file_version: number | null;
  text_updated_at: string | null;
  cancelled_by: number | null;
  created_at: string;
  updated_at: string;
};

const SERVICE: Actor = { id: null, name: "Сервис" };
const panelUrl = (ctx: Ctx, id: number) => `${ctx.config.publicUrl}/videos/${id}`;

export function publicationsOf(ctx: Ctx, videoId: number): PublicationRow[] {
  return ctx.db.prepare("SELECT * FROM publications WHERE video_id = ?").all(videoId) as PublicationRow[];
}

const getPublication = (ctx: Ctx, id: number) => ctx.db.prepare("SELECT * FROM publications WHERE id = ?").get(id) as PublicationRow | undefined;

export function anyPublished(ctx: Ctx, videoId: number): boolean {
  return !!ctx.db.prepare("SELECT 1 FROM publications WHERE video_id = ? AND status IN ('published', 'publishing', 'deleted') LIMIT 1").get(videoId);
}

// ---------- план выхода

const platformsOfVideo = (v: VideoRow): Platform[] => {
  try {
    const a = JSON.parse(v.platforms);
    return PLATFORMS.filter((p) => Array.isArray(a) && a.includes(p));
  } catch {
    return [];
  }
};

/**
 * Видео одобрено (или принято без Одобрения): по Публикации на каждую Площадку.
 * Время — «сейчас», точное (прошло — сразу) или ближайший свободный Слот Площадки (тикет 09, п. 5).
 */
export function schedulePublications(ctx: Ctx, videoId: number): number {
  const v = getVideo(ctx, videoId);
  if (!v || v.status !== "approved") return 0;
  const settings = getSection(ctx, "platforms");
  const base = new Date((v as VideoRow & { approved_at: string | null }).approved_at ?? ctx.now().toISOString());
  const start = base.getTime() > ctx.now().getTime() ? base : ctx.now();
  const choice: TimeChoice = v.time_kind === "exact" && v.time_at ? { kind: "exact", at: new Date(v.time_at) } : v.time_kind === "next_slot" ? { kind: "next_slot" } : { kind: "now" };
  const have = new Set(publicationsOf(ctx, v.id).map((p) => p.platform));
  const now = iso(ctx.now());
  let n = 0;
  for (const p of platformsOfVideo(v)) {
    if (have.has(p)) continue;
    const at = pickPublishTime(choice, settings[p].slots, takenTimes(ctx, p), start);
    ctx.db.prepare(`INSERT INTO publications (video_id, platform, status, scheduled_at, next_attempt_at, created_at, updated_at)
      VALUES (?, ?, 'scheduled', ?, ?, ?, ?)`).run(v.id, p, iso(at), iso(at), now, now);
    n++;
  }
  return n;
}

// ---------- подписанная ссылка на файл (24 ч): Instagram, Threads, Buffer, длинное видео Facebook забирают его сами

const LINK_TTL_MS = 24 * 3600_000;

function linkKey(ctx: Ctx): Buffer {
  const file = path.join(ctx.config.dataDir, "media-link.key");
  try {
    return fs.readFileSync(file);
  } catch {
    fs.mkdirSync(ctx.config.dataDir, { recursive: true });
    const key = crypto.randomBytes(32);
    try {
      fs.writeFileSync(file, key, { mode: 0o600, flag: "wx" });
      return key;
    } catch {
      return fs.readFileSync(file); // другая служба успела создать
    }
  }
}

const sign = (ctx: Ctx, payload: string) => crypto.createHmac("sha256", linkKey(ctx)).update(payload).digest("base64url").slice(0, 32);

export function mediaUrl(ctx: Ctx, fileId: number): string {
  const exp = Math.floor((ctx.now().getTime() + LINK_TTL_MS) / 1000);
  const payload = `${fileId}.${exp}`;
  return `${ctx.config.publicUrl}/media/${payload}.${sign(ctx, payload)}/video.mp4`;
}

/** Файл по подписанной ссылке или null (подпись не та, срок вышел, файла нет). */
export function mediaFile(ctx: Ctx, token: string): FileRow | null {
  const m = /^(\d+)\.(\d+)\.([\w-]{32})$/.exec(token);
  if (!m) return null;
  const expected = sign(ctx, `${m[1]}.${m[2]}`);
  if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(m[3]!))) return null;
  if (Number(m[2]) * 1000 < ctx.now().getTime()) return null;
  const f = ctx.db.prepare("SELECT * FROM video_files WHERE id = ?").get(Number(m[1])) as FileRow | undefined;
  return f && fs.existsSync(f.path) ? f : null;
}

// ---------- работник

/** После перезапуска: взятые, но не законченные — вернуть в очередь (могли не дойти до Площадки). */
export function resetStalePublications(ctx: Ctx): number {
  return Number(ctx.db.prepare("UPDATE publications SET started_at = NULL WHERE started_at IS NOT NULL AND status IN ('scheduled', 'publishing')").run().changes);
}

/** Взять следующую Публикацию этой Площадки, которой пора выходить (или проверить отложенную). С текстом от другой версии файла — ждёт (тикет 51). */
function claim(ctx: Ctx, p: Platform): PublicationRow | undefined {
  const now = iso(ctx.now());
  const row = ctx.db.prepare(`SELECT * FROM publications WHERE platform = ? AND status IN ('scheduled', 'publishing') AND started_at IS NULL
    AND COALESCE(next_attempt_at, scheduled_at) <= ? AND (external_id IS NOT NULL OR NOT ${textOnHold()}) ORDER BY COALESCE(next_attempt_at, scheduled_at), id LIMIT 1`).get(p, now) as PublicationRow | undefined;
  if (!row) return undefined;
  const ok = ctx.db.prepare(`UPDATE publications SET started_at = ?, status = 'publishing', updated_at = ? WHERE id = ? AND started_at IS NULL
    AND (external_id IS NOT NULL OR NOT ${textOnHold()})`).run(now, now, row.id);
  return ok.changes ? { ...row, status: "publishing", started_at: now } : undefined;
}

function textOf(ctx: Ctx, videoId: number, p: Platform): (PostParts & { text: string }) | null {
  const r = ctx.db.prepare("SELECT * FROM video_texts WHERE video_id = ? AND platform = ?").get(videoId, p) as
    { title: string; body: string; signature: string; hashtags: string } | undefined;
  if (!r) return null;
  let hashtags: string[] = [];
  try {
    hashtags = JSON.parse(r.hashtags);
  } catch {
    /* пусто */
  }
  return { title: r.title, body: r.body, signature: r.signature, hashtags, text: composePost({ body: r.body, signature: r.signature, hashtags }) };
}

/** Одна попытка по Публикации этой Площадки. false — делать нечего. */
export async function runNextPublication(ctx: Ctx, p: Platform): Promise<boolean> {
  const pub = claim(ctx, p);
  if (!pub) return false;
  const v = getVideo(ctx, pub.video_id);
  try {
    if (!v || v.status !== "approved") {
      ctx.db.prepare("UPDATE publications SET status = 'cancelled', started_at = NULL, error = 'Видео закрыто', updated_at = ? WHERE id = ?").run(iso(ctx.now()), pub.id);
      return true;
    }
    if (!ctx.adapters?.[p] && !isConnected(ctx, p)) {
      await waitConnection(ctx, pub, v, getConnection(ctx, p)?.status === "expired" ? "доступ истёк" : "Площадка не подключена");
      return true;
    }
    const adapter = adapterFor(ctx, p);
    let result: PublishResult;
    if (pub.external_id && adapter.poll) {
      result = await adapter.poll(pub.external_id); // Buffer ещё публиковал — спрашиваем
    } else {
      const file = currentFile(ctx, v.id);
      const text = textOf(ctx, v.id, p);
      if (!file || !fs.existsSync(file.path))
        result = { ok: false, error: file?.deleted_at ? "Файл Видео удалён по сроку хранения" : "Файл Видео не найден на сервере" };
      else if (!text) result = { ok: false, error: "Нет текста для этой Площадки" };
      else {
        ctx.db.prepare("UPDATE publications SET file_version = ? WHERE id = ?").run(file.version, pub.id);
        result = await adapter.publish({
          videoPath: file.path, size: file.size, durationSec: file.duration_sec, width: file.width, height: file.height,
          videoUrl: mediaUrl(ctx, file.id), telegramFileId: file.telegram_file_id, title: text.title, text: text.text, hashtags: text.hashtags,
        });
      }
    }
    await applyResult(ctx, pub, v, result);
  } catch (e) {
    await applyResult(ctx, pub, v!, { ok: false, error: `сбой сервиса: ${(e as Error).message}`.slice(0, 300) });
  }
  return true;
}

async function applyResult(ctx: Ctx, pub: PublicationRow, v: VideoRow, r: PublishResult): Promise<void> {
  const now = iso(ctx.now());
  const name = PLATFORM_NAMES[pub.platform];
  if (r.ok && r.pending) {
    // Площадка ещё публикует — спросим через 2 минуты (не считается неудачей).
    ctx.db.prepare("UPDATE publications SET external_id = ?, started_at = NULL, next_attempt_at = ?, updated_at = ? WHERE id = ?")
      .run(r.externalId, iso(new Date(ctx.now().getTime() + 2 * 60_000)), now, pub.id);
    return;
  }
  if (r.ok) {
    ctx.db.prepare(`UPDATE publications SET status = ?, started_at = NULL, external_id = ?, url = ?, published_at = ?, error = NULL, next_attempt_at = NULL,
      updated_at = ? WHERE id = ?`).run(movePublication("publishing", "published"), r.externalId, r.url, now, now, pub.id);
    audit(ctx, SERVICE, "publication_published", `Видео №${v.id} «${v.title}»: вышла на ${name}${r.url ? ` — ${r.url}` : ""}`);
    const author = getPerson(ctx, v.author_id);
    if (author && author.role !== "admin") {
      await notifyPerson(ctx, author, "published", `Вышла на ${name}`, `Видео №${v.id} «${v.title}»${r.url ? `: ${r.url}` : ""}`, "🚀",
        { videoId: v.id, publicationId: pub.id });
    }
    await maybeComplete(ctx, v.id);
    return;
  }
  if (r.accessExpired) {
    await markExpired(ctx, pub.platform, r.error);
    await waitConnection(ctx, pub, v, r.error);
    return;
  }
  const attempt = pub.attempts + 1;
  const next = afterFailedAttempt(attempt, false);
  if (next === "scheduled") {
    // Ждёт автоповтора — «Запланирована», её можно отменить.
    ctx.db.prepare("UPDATE publications SET status = ?, attempts = ?, error = ?, started_at = NULL, external_id = NULL, next_attempt_at = ?, updated_at = ? WHERE id = ?")
      .run(movePublication("publishing", "scheduled"), attempt, r.error, iso(new Date(ctx.now().getTime() + RETRY_DELAY_MS)), now, pub.id);
    audit(ctx, SERVICE, "publication_retry", `Видео №${v.id} «${v.title}», ${name}: попытка ${attempt} не удалась — ${r.error}. Повтор через 10 мин`);
    return;
  }
  ctx.db.prepare("UPDATE publications SET status = ?, attempts = ?, error = ?, started_at = NULL, external_id = NULL, next_attempt_at = NULL, updated_at = ? WHERE id = ?")
    .run(movePublication("publishing", "error"), attempt, r.error, now, pub.id);
  audit(ctx, SERVICE, "publication_error", `Видео №${v.id} «${v.title}», ${name}: Ошибка после ${attempt} попыток — ${r.error}`);
  const title = `Ошибка Публикации · ${name}`;
  const body = `«${v.title}» (№${v.id}): ${r.error}\nСервис повторил 3 раза за 30 минут — дальше только «Повторить».`;
  const ref = { videoId: v.id, publicationId: pub.id };
  const author = getPerson(ctx, v.author_id);
  if (author && author.role !== "admin") await notifyPerson(ctx, author, "publish_error", title, body, "⚠️", ref);
  await notifyAdmins(ctx, "publish_error", title, body, "⚠️", ref);
}

/** «Ждёт подключения Площадки»: выйдет сама после переподключения (platforms.connected). */
async function waitConnection(ctx: Ctx, pub: PublicationRow, v: VideoRow, reason: string): Promise<void> {
  const now = iso(ctx.now());
  ctx.db.prepare("UPDATE publications SET status = 'waiting_connection', started_at = NULL, error = ?, external_id = NULL, updated_at = ? WHERE id = ?")
    .run(reason, now, pub.id);
  audit(ctx, SERVICE, "publication_waiting", `Видео №${v.id} «${v.title}», ${PLATFORM_NAMES[pub.platform]}: ждёт подключения Площадки (${reason})`);
}

/** Все Публикации вышли или отменены → Видео «Завершено», Админам — сводка. */
async function maybeComplete(ctx: Ctx, videoId: number): Promise<void> {
  const v = getVideo(ctx, videoId);
  if (!v || v.status !== "approved") return;
  const pubs = publicationsOf(ctx, videoId);
  if (!pubs.length || !pubs.every((p) => FINAL_PUBLICATION_STATUSES.includes(p.status))) return;
  const now = iso(ctx.now());
  ctx.db.prepare("UPDATE videos SET status = ?, status_at = ?, updated_at = ? WHERE id = ?").run(moveVideo(v.status, "completed"), now, now, v.id);
  const out = sortPlatforms(pubs.filter((p) => p.status === "published").map((p) => p.platform));
  audit(ctx, SERVICE, "video_completed", `Видео №${v.id} «${v.title}» завершено: вышло на ${out.length} из ${pubs.length} Площадок`);
  if (!out.length) return;
  const lines = pubs.filter((p) => p.status === "published").map((p) => `${PLATFORM_NAMES[p.platform]}${p.url ? ` — ${p.url}` : ""}`).join("\n");
  await notifyAdmins(ctx, "all_published", `Все Публикации вышли · «${v.title}»`, `${out.length} из ${pubs.length} Площадок:\n${lines}`, "✅", { videoId: v.id });
}

// ---------- действия из карточки

function editablePublication(ctx: Ctx, actor: PersonRow, id: number): { pub: PublicationRow; v: VideoRow } {
  const pub = getPublication(ctx, id);
  if (!pub) throw new UserError("Публикация не найдена", "not_found", 404);
  const v = visibleVideo(ctx, actor, pub.video_id);
  return { pub, v };
}

/** «Повторить» после Ошибки: снова в очередь, попытки с нуля. */
export function retryPublication(ctx: Ctx, actor: PersonRow, id: number, ip?: string): void {
  const { pub, v } = editablePublication(ctx, actor, id);
  if (pub.status !== "error") throw new UserError("Повторять нечего: Публикация не в Ошибке");
  if (actor.role !== "admin" && v.author_id !== actor.id) {
    throw new UserError("Повторить может Админ или автор Видео", "forbidden", 403);
  }
  const now = iso(ctx.now());
  ctx.db.prepare("UPDATE publications SET status = ?, attempts = 0, error = NULL, next_attempt_at = ?, started_at = NULL, updated_at = ? WHERE id = ?")
    .run(movePublication(pub.status, "scheduled"), now, now, pub.id);
  audit(ctx, actorOf(actor, ip), "publication_retry_manual", `Видео №${v.id} «${v.title}», ${PLATFORM_NAMES[pub.platform]}: «Повторить»`);
}

/** «Отменить» до выхода. Если все остальные вышли или отменены — Видео завершается. */
export async function cancelPublication(ctx: Ctx, actor: PersonRow, id: number, ip?: string): Promise<void> {
  const { pub, v } = editablePublication(ctx, actor, id);
  if (pub.status === "publishing") throw new UserError("Публикация уже выходит — отменить нельзя");
  if (!["scheduled", "error", "waiting_connection"].includes(pub.status) || !canEditPublication(personOf(actor), { authorId: v.author_id, status: v.status }, pub)) {
    throw new UserError("Отменить эту Публикацию нельзя");
  }
  const now = iso(ctx.now());
  ctx.db.prepare("UPDATE publications SET status = ?, cancelled_by = ?, started_at = NULL, next_attempt_at = NULL, updated_at = ? WHERE id = ?")
    .run(movePublication(pub.status, "cancelled"), actor.id, now, pub.id);
  audit(ctx, actorOf(actor, ip), "publication_cancelled", `Видео №${v.id} «${v.title}», ${PLATFORM_NAMES[pub.platform]}: Публикация отменена`);
  await maybeComplete(ctx, v.id);
}

/** «Удалить с Площадки» — только Админ: вышедший пост удаляется через API, Публикация — «Удалена». */
export async function deletePublished(ctx: Ctx, admin: PersonRow, id: number, ip?: string): Promise<void> {
  const { pub, v } = editablePublication(ctx, admin, id);
  if (admin.role !== "admin") throw new UserError("Удалить вышедший пост может только Админ", "forbidden", 403);
  if (pub.status !== "published") throw new UserError("Публикация не вышла — удалять нечего");
  if (!canDeletePublished(pub.platform)) throw new UserError(NO_DELETE_NOTE[pub.platform] ?? "Эта Площадка не даёт удалить пост");
  if (!pub.external_id) throw new UserError("Нет id поста на Площадке — удалите в приложении Площадки");
  const adapter = adapterFor(ctx, pub.platform);
  if (!adapter.remove) throw new UserError("Эта Площадка не даёт удалить пост");
  const r = await adapter.remove(pub.external_id);
  if (!r.ok) {
    if (r.accessExpired) await markExpired(ctx, pub.platform, r.error);
    throw new UserError(`${PLATFORM_NAMES[pub.platform]} не удалил пост: ${r.error}`);
  }
  const now = iso(ctx.now());
  ctx.db.prepare("UPDATE publications SET status = ?, cancelled_by = ?, updated_at = ? WHERE id = ?")
    .run(movePublication(pub.status, "deleted"), admin.id, now, pub.id);
  audit(ctx, actorOf(admin, ip), "publication_deleted", `Видео №${v.id} «${v.title}», ${PLATFORM_NAMES[pub.platform]}: пост удалён с Площадки${pub.url ? ` (${pub.url})` : ""}`);
}

/** Правка текста вышедшей Публикации (YouTube, Facebook, Telegram — тикет 14): сохранить и обновить на Площадке. */
export async function updatePublishedText(ctx: Ctx, admin: PersonRow, id: number, input: any, ip?: string): Promise<void> {
  const { pub, v } = editablePublication(ctx, admin, id);
  if (pub.status !== "published") throw new UserError("Публикация ещё не вышла — поправьте текст обычной правкой");
  if (!canEditPublishedTexts(pub.platform)) throw new UserError(NO_EDIT_NOTE[pub.platform] ?? "Эта Площадка не даёт менять вышедший пост");
  if (admin.role !== "admin") throw new UserError("Вышедшую Публикацию правит только Админ", "forbidden", 403);
  let hashtags: string[];
  try {
    hashtags = normalizeEditTags(input?.hashtags ?? "");
  } catch (e) {
    throw new UserError((e as Error).message);
  }
  const parts: PostParts = {
    title: pub.platform === "youtube" ? String(input?.title ?? "").trim() : "",
    body: String(input?.body ?? "").trim(),
    signature: String(input?.signature ?? "").trim(),
    hashtags,
  };
  const problem = postProblem(pub.platform, parts);
  if (problem) throw new UserError(problem);
  if (!pub.external_id) throw new UserError("Нет id поста на Площадке — поправьте в приложении Площадки");
  const adapter = adapterFor(ctx, pub.platform);
  if (!adapter.updateText) throw new UserError("Эта Площадка не даёт менять вышедший пост");
  const text = composePost(parts);
  const r = await adapter.updateText(pub.external_id, { title: parts.title, text, hashtags: parts.hashtags });
  if (!r.ok) {
    if (r.accessExpired) await markExpired(ctx, pub.platform, r.error);
    throw new UserError(`${PLATFORM_NAMES[pub.platform]} не обновил текст: ${r.error}`);
  }
  const now = iso(ctx.now());
  ctx.db.prepare("UPDATE video_texts SET title = ?, body = ?, signature = ?, hashtags = ?, model = '', edited_by = ?, updated_at = ? WHERE video_id = ? AND platform = ?")
    .run(parts.title, parts.body, parts.signature, JSON.stringify(parts.hashtags), admin.display_name, now, v.id, pub.platform);
  ctx.db.prepare("UPDATE publications SET text_updated_at = ?, updated_at = ? WHERE id = ?").run(now, now, pub.id);
  audit(ctx, actorOf(admin, ip), "publication_text_updated", `Видео №${v.id} «${v.title}»: текст вышедшей Публикации обновлён на ${PLATFORM_NAMES[pub.platform]}`);
}

// ---------- перенос (тикет 31): в свободный Слот той же Площадки или на другое время

/** Занятые моменты выхода Площадки (все, кроме отменённых), без Публикации `exceptId`. */
export function takenTimes(ctx: Ctx, p: Platform, exceptId = 0): Date[] {
  return (ctx.db.prepare("SELECT scheduled_at FROM publications WHERE platform = ? AND status != 'cancelled' AND id != ?").all(p, exceptId) as { scheduled_at: string }[])
    .map((r) => new Date(r.scheduled_at));
}

/** Переносить можно только ещё не начатую «Запланирована»; вышедшие, с ошибкой, выходящие — нет. Права — как у правки (тикет 09, п. 6). */
export function canMove(viewer: PersonRow, v: VideoRow, p: PublicationRow): boolean {
  return p.status === "scheduled" && !p.started_at && !p.external_id && v.status === "approved"
    && canEditPublication(personOf(viewer), { authorId: v.author_id, status: v.status }, p);
}

const whenLabel = (d: Date) => {
  const x = localParts(d);
  return `${x.date} ${x.time}`;
};

/** Свободные Слоты той же Площадки для шторки «Перенести». */
export function moveOptions(ctx: Ctx, actor: PersonRow, id: number) {
  const { pub, v } = editablePublication(ctx, actor, id);
  const slots = getSection(ctx, "platforms")[pub.platform].slots;
  return {
    id: pub.id,
    videoId: v.id,
    title: v.title,
    platform: pub.platform,
    platformName: PLATFORM_NAMES[pub.platform],
    at: pub.scheduled_at,
    canMove: canMove(actor, v, pub),
    slots: freeSlotsAhead(slots, takenTimes(ctx, pub.platform), ctx.now(), 14, 8).map((d) => ({ at: iso(d), ...localParts(d) })),
  };
}

/** Перенести Публикацию на `atIso`. Не раньше чем через минуту — перенос сам ничего не выпускает. Пишется в Журнал. */
export function moveToTime(ctx: Ctx, actor: PersonRow, id: number, atIso: unknown, ip?: string): PublicationRow {
  const { pub, v } = editablePublication(ctx, actor, id);
  if (pub.status === "published" || pub.status === "deleted") throw new UserError("Публикация уже вышла — переносить нечего");
  if (pub.status === "error") throw new UserError("Публикация в Ошибке — нажмите «Повторить» или отмените её");
  if (pub.status === "publishing" || pub.started_at || pub.external_id) throw new UserError("Публикация уже выходит — перенести нельзя");
  if (pub.status === "waiting_connection") throw new UserError("Публикация ждёт подключения Площадки — выйдет сама после подключения");
  if (pub.status !== "scheduled") throw new UserError("Эту Публикацию перенести нельзя");
  if (!canMove(actor, v, pub)) throw new UserError("Перенести эту Публикацию нельзя: после Одобрения время меняет Админ", "forbidden", 403);
  const to = new Date(typeof atIso === "string" ? atIso : NaN);
  const problem = moveProblem(to, takenTimes(ctx, pub.platform, pub.id), ctx.now());
  if (problem) throw new UserError(problem);
  const now = iso(ctx.now());
  const ok = ctx.db.prepare(`UPDATE publications SET scheduled_at = ?, next_attempt_at = ?, attempts = 0, error = NULL, updated_at = ?
    WHERE id = ? AND status = 'scheduled' AND started_at IS NULL AND external_id IS NULL`).run(iso(to), iso(to), now, pub.id);
  if (!ok.changes) throw new UserError("Публикация уже выходит — перенести нельзя");
  audit(ctx, actorOf(actor, ip), "publication_moved",
    `Видео №${v.id} «${v.title}», ${PLATFORM_NAMES[pub.platform]}: перенесена с ${whenLabel(new Date(pub.scheduled_at))} на ${whenLabel(to)}`);
  return getPublication(ctx, pub.id)!;
}

// ---------- карточка Видео

export function publicationsView(ctx: Ctx, viewer: PersonRow, v: VideoRow) {
  const me = personOf(viewer);
  const ref = { authorId: v.author_id, status: v.status };
  const settings = getSection(ctx, "platforms");
  const held = heldTexts(ctx, v.id);
  return Object.fromEntries(publicationsOf(ctx, v.id).map((p) => {
    const conn = getConnection(ctx, p.platform);
    return [p.platform, {
      id: p.id,
      status: p.status,
      statusLabel: PUBLICATION_STATUS_LABEL[p.status],
      scheduledAt: p.scheduled_at,
      nextAttemptAt: p.next_attempt_at,
      attempts: p.attempts,
      url: p.url,
      publishedAt: p.published_at,
      error: p.error,
      /** Файл заменён после текстов: выйдет, когда текст перепишут или оставят. */
      waitsTexts: p.status === "scheduled" && !p.external_id && held.includes(p.platform),
      textUpdatedAt: p.text_updated_at,
      method: settings[p.platform].method,
      connection: conn?.status ?? "disconnected",
      editAfter: canEditPublishedTexts(p.platform),
      updateLabel: UPDATE_LABEL[p.platform] ?? null,
      noEditNote: NO_EDIT_NOTE[p.platform] ?? null,
      can: {
        retry: p.status === "error" && (viewer.role === "admin" || v.author_id === viewer.id),
        cancel: ["scheduled", "error", "waiting_connection"].includes(p.status) && canEditPublication(me, ref, p),
        updateText: p.status === "published" && viewer.role === "admin" && canEditPublishedTexts(p.platform) && !!p.external_id,
        connect: p.status === "waiting_connection" && viewer.role === "admin",
        delete: p.status === "published" && viewer.role === "admin" && canDeletePublished(p.platform) && !!p.external_id,
        move: canMove(viewer, v, p),
      },
      noDeleteNote: p.status === "published" && viewer.role === "admin" ? NO_DELETE_NOTE[p.platform] ?? null : null,
    }];
  }));
}

/** Тексты Площадки уже нельзя менять обычной правкой: Публикация выходит или вышла. */
export function textLocked(ctx: Ctx, videoId: number, p: Platform): boolean {
  const row = ctx.db.prepare("SELECT status FROM publications WHERE video_id = ? AND platform = ?").get(videoId, p) as { status: PublicationStatus } | undefined;
  return !!row && (row.status === "publishing" || row.status === "published" || row.status === "deleted");
}
