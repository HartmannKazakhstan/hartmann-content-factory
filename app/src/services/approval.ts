// Одобрение (тикет 29): очередь, правка предложения Оператора, Одобрить / На Доработку / Отклонить,
// отзыв Оператором, снова на Одобрение, «Переписать тексты по новому файлу», история решений.
import { DECISION_LABEL, canDecide, canResubmit, canWithdraw, decisionComment, normalizeApproval, waitLabel, type DecisionKind } from "../domain/approval.ts";
import { IntakeError, timeLabel, type Choice } from "../domain/intake.ts";
import { PLATFORM_NAMES } from "../domain/settings.ts";
import { pickPublishTime, type TimeChoice } from "../domain/slots.ts";
import { canEditTexts } from "../domain/texts.ts";
import type { Platform } from "../domain/types.ts";
import { moveVideo } from "../domain/video.ts";
import { audit } from "./audit.ts";
import { iso, type Ctx } from "./context.ts";
import { deliver } from "./notifications.ts";
import { UserError, actorOf, getPerson, notifyAdmins, type PersonRow } from "./people.ts";
import { getSection } from "./settings.ts";
import { thumbsOf } from "./thumbs.ts";
import { acceptTexts, staleTexts } from "./text-versions.ts";
import { enqueueTexts, platformsOf } from "./texts.ts";
import { schedulePublications, takenTimes } from "./publications.ts";
import { currentFile, enabledPlatforms, getVideo, personOf, visibleVideo, type VideoRow } from "./videos.ts";

type DecisionRow = { id: number; video_id: number; kind: DecisionKind; comment: string; person_id: number | null; file_version: number | null; created_at: string };

const panelUrl = (ctx: Ctx, id: number) => `${ctx.config.publicUrl}/videos/${id}`;

function record(ctx: Ctx, videoId: number, kind: DecisionKind, by: number | null, comment = "") {
  const version = currentFile(ctx, videoId)?.version ?? null;
  ctx.db.prepare("INSERT INTO video_decisions (video_id, kind, comment, person_id, file_version, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(videoId, kind, comment, by, version, iso(ctx.now()));
}

const asUser = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    if (e instanceof IntakeError) throw new UserError(e.message);
    throw e;
  }
};

/**
 * Уведомление автору о решении. В Telegram — сообщение, на которое можно ответить новым файлом
 * (как на любое сообщение бота о Видео — замена файла, тикет 27).
 */
async function tellAuthor(ctx: Ctx, v: VideoRow, kind: string, title: string, body: string, icon: string): Promise<void> {
  const author = getPerson(ctx, v.author_id);
  if (!author || author.role === "admin") return; // Видео Админа Одобрения не ждут
  await deliver(ctx, [author], { kind, title, body, icon, videoId: v.id }, async (who) => {
    const id = await ctx.telegram.send(who.telegram_id!, `${icon} ${title}\n${body}`, { keyboard: [[{ text: "Открыть в панели", url: panelUrl(ctx, v.id) }]] });
    if (id) ctx.db.prepare("INSERT OR REPLACE INTO bot_messages (chat_id, message_id, video_id) VALUES (?, ?, ?)").run(who.telegram_id, id, v.id);
    return id !== null;
  });
}

/** Админам: Видео встало в очередь Одобрения (после текстов или снова с Доработки). */
export async function announceWaiting(ctx: Ctx, v: VideoRow, again = false): Promise<void> {
  const author = getPerson(ctx, v.author_id);
  await notifyAdmins(ctx, "approval_waiting", again ? "Снова ждёт Одобрения" : "Видео ждёт Одобрения",
    `№${v.id} «${v.title}» от ${author?.display_name ?? "—"}.`, "🕓", { videoId: v.id });
}

// ---------- очередь

/** Видео, ждущие Одобрения: старейшее — первым. */
export function approvalQueue(ctx: Ctx) {
  const rows = ctx.db.prepare("SELECT * FROM videos WHERE status = 'awaiting_approval' ORDER BY status_at, id").all() as VideoRow[];
  const people = new Map((ctx.db.prepare("SELECT id, display_name FROM people").all() as { id: number; display_name: string }[]).map((p) => [p.id, p.display_name]));
  const now = ctx.now();
  const thumbs = thumbsOf(ctx, rows.map((v) => v.id));
  return {
    items: rows.map((v) => ({
      id: v.id,
      title: v.title,
      author: people.get(v.author_id) ?? "—",
      waitingSince: v.status_at,
      wait: waitLabel(new Date(v.status_at), now),
      platforms: platformsOf(v),
      thumb: thumbs.get(v.id) ?? null,
    })),
  };
}

export function queueSize(ctx: Ctx): number {
  return (ctx.db.prepare("SELECT COUNT(*) AS n FROM videos WHERE status = 'awaiting_approval'").get() as { n: number }).n;
}

// ---------- для карточки и экрана Одобрения

/** Ориентир выхода по Площадкам, если одобрить сейчас: «сразу», точное время или ближайший свободный Слот (занятые — пропускаем). */
export function exitPreview(ctx: Ctx, choice: Choice): Partial<Record<Platform, string>> {
  const settings = getSection(ctx, "platforms");
  const now = ctx.now();
  const tc: TimeChoice = choice.time.kind === "exact" && choice.time.at ? { kind: "exact", at: new Date(choice.time.at) } : choice.time.kind === "next_slot" ? { kind: "next_slot" } : { kind: "now" };
  const out: Partial<Record<Platform, string>> = {};
  for (const p of choice.platforms) {
    const at = pickPublishTime(tc, settings[p].slots, takenTimes(ctx, p), now);
    out[p] = at.getTime() === now.getTime() ? "сразу" : timeLabel("exact", at.toISOString());
  }
  return out;
}

export function approvalView(ctx: Ctx, viewer: PersonRow, v: VideoRow) {
  const me = personOf(viewer);
  const ref = { authorId: v.author_id, status: v.status };
  const decisions = ctx.db.prepare("SELECT * FROM video_decisions WHERE video_id = ? ORDER BY id DESC").all(v.id) as DecisionRow[];
  const names = new Map((ctx.db.prepare("SELECT id, display_name FROM people").all() as { id: number; display_name: string }[]).map((p) => [p.id, p.display_name]));
  const x = v as VideoRow & { approved_at: string | null };
  const stale = staleTexts(ctx, v.id);
  const hasTexts = (ctx.db.prepare("SELECT COUNT(*) AS n FROM video_texts WHERE video_id = ?").get(v.id) as { n: number }).n > 0;
  const lastRework = decisions.find((d) => d.kind === "rework");
  const exits = v.time_kind ? exitPreview(ctx, { platforms: platformsOf(v), time: { kind: v.time_kind, at: v.time_at } }) : {};
  return {
    approvedAt: x.approved_at,
    exits,
    reworkComment: v.status === "rework" || v.status === "awaiting_approval" ? lastRework?.comment ?? null : null,
    decisions: decisions.map((d) => ({
      kind: d.kind,
      label: DECISION_LABEL[d.kind],
      comment: d.comment,
      by: d.person_id ? names.get(d.person_id) ?? "—" : "Сервис",
      fileVersion: d.file_version,
      at: d.created_at,
    })),
    /** Файл заменён после текстов (и прежние для новой версии не оставляли): на каких Площадках. */
    newFile: stale.length > 0,
    staleTexts: stale,
    can: {
      decide: canDecide(me, ref),
      withdraw: canWithdraw(me, ref),
      resubmit: canResubmit(me, ref),
      rewriteByFile: canEditTexts(me, ref) && hasTexts,
      keepTexts: canEditTexts(me, ref) && v.status === "approved" && stale.length > 0,
    },
  };
}

// ---------- действия

function deciding(ctx: Ctx, admin: PersonRow, id: number): VideoRow {
  const v = visibleVideo(ctx, admin, id);
  if (!canDecide(personOf(admin), { authorId: v.author_id, status: v.status })) {
    throw new UserError(admin.role === "admin" ? "Это Видео уже не ждёт Одобрения" : "Решает только Админ", admin.role === "admin" ? "bad_request" : "forbidden", admin.role === "admin" ? 400 : 403);
  }
  return v;
}

/** Админ меняет предложение Оператора (Площадки, время) до решения. Новым Площадкам ИИ пишет тексты. */
export function saveProposal(ctx: Ctx, admin: PersonRow, id: number, input: unknown, ip?: string): void {
  const v = deciding(ctx, admin, id);
  const choice = asUser(() => normalizeApproval(input, enabledPlatforms(ctx), currentFile(ctx, v.id)?.size ?? 0, ctx.now()));
  const before = platformsOf(v);
  const same = before.length === choice.platforms.length && before.every((p) => choice.platforms.includes(p))
    && v.time_kind === choice.time.kind && (v.time_at ?? null) === (choice.time.at ?? null);
  if (same) return;
  const withText = new Set((ctx.db.prepare("SELECT platform FROM video_texts WHERE video_id = ?").all(v.id) as { platform: string }[]).map((r) => r.platform));
  const missing = choice.platforms.filter((p) => !withText.has(p));
  const now = iso(ctx.now());
  ctx.db.exec("BEGIN");
  try {
    ctx.db.prepare("UPDATE videos SET platforms = ?, time_kind = ?, time_at = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(choice.platforms), choice.time.kind, choice.time.at ?? null, now, v.id);
    for (const p of missing) enqueueTexts(ctx, v.id, { platform: p, by: admin.id });
    const what = `${choice.platforms.map((p) => PLATFORM_NAMES[p]).join(", ")} · выход ${timeLabel(choice.time.kind, choice.time.at ?? null)}`;
    record(ctx, v.id, "proposal", admin.id, what);
    ctx.db.exec("COMMIT");
    audit(ctx, actorOf(admin, ip), "approval_proposal", `Видео №${v.id} «${v.title}»: Площадки и время изменены — ${what}`);
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
}

const fileChanged = (version: number) => new UserError(`Файл заменён, сейчас версия ${version}. Посмотрите новый файл и тексты и решите ещё раз`);

/** Одобрить: можно сразу изменить Площадки и время. «Сейчас» — сразу после Одобрения, от него же считаются Слоты. */
export async function approve(ctx: Ctx, admin: PersonRow, id: number, input: unknown, ip?: string): Promise<void> {
  const v = deciding(ctx, admin, id);
  const choice = asUser(() => normalizeApproval(input, enabledPlatforms(ctx), currentFile(ctx, v.id)?.size ?? 0, ctx.now()));
  const withText = new Set((ctx.db.prepare("SELECT platform FROM video_texts WHERE video_id = ?").all(v.id) as { platform: string }[]).map((r) => r.platform));
  const open = ctx.db.prepare("SELECT platform FROM text_jobs WHERE video_id = ? AND done_at IS NULL").all(v.id) as { platform: string | null }[];
  const notReady = choice.platforms.filter((p) => !withText.has(p) || open.some((j) => j.platform === null || j.platform === p));
  if (notReady.length) throw new UserError(`Тексты ещё пишутся: ${notReady.map((p) => PLATFORM_NAMES[p]).join(", ")} — подождите минуту`);
  // Решение — про тот файл, который Админ видел: иначе новый файл или тексты по прежнему выйдут незаметно (тикет 51).
  const seen = (input as { fileVersion?: unknown } | null)?.fileVersion;
  const version = currentFile(ctx, v.id)?.version ?? 1;
  const stale = staleTexts(ctx, v.id).filter((p) => choice.platforms.includes(p));
  if ((seen !== undefined || stale.length > 0) && seen !== version) throw fileChanged(version);
  const now = iso(ctx.now());
  const exits = exitPreview(ctx, choice);
  ctx.db.exec("BEGIN");
  try {
    ctx.db.prepare(`UPDATE videos SET status = ?, status_at = ?, platforms = ?, time_kind = ?, time_at = ?, approved_at = ?, approved_by = ?,
      updated_at = ? WHERE id = ?`)
      .run(moveVideo(v.status, "approved"), now, JSON.stringify(choice.platforms), choice.time.kind, choice.time.at ?? null, now, admin.id, now, v.id);
    record(ctx, v.id, "approved", admin.id, stale.length ? `тексты по прежнему файлу: ${stale.map((p) => PLATFORM_NAMES[p]).join(", ")}` : "");
    if (stale.length) acceptTexts(ctx, v.id, version);
    schedulePublications(ctx, v.id);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  const list = choice.platforms.map((p) => `${PLATFORM_NAMES[p]} — ${exits[p]}`).join("\n");
  audit(ctx, actorOf(admin, ip), "video_approved", `Видео №${v.id} «${v.title}» одобрено: ${choice.platforms.map((p) => `${PLATFORM_NAMES[p]} (${exits[p]})`).join(", ")}`);
  await tellAuthor(ctx, v, "approved", "Одобрено", `Видео №${v.id} «${v.title}».\n${list}`, "✅");
}

/** Вернуть на Доработку с комментарием: Оператор правит тексты или присылает новый файл ответом боту. */
export async function sendToRework(ctx: Ctx, admin: PersonRow, id: number, rawComment: unknown, ip?: string): Promise<void> {
  const v = deciding(ctx, admin, id);
  const comment = asUser(() => decisionComment("rework", rawComment));
  const now = iso(ctx.now());
  ctx.db.exec("BEGIN");
  try {
    ctx.db.prepare("UPDATE videos SET status = ?, status_at = ?, updated_at = ? WHERE id = ?").run(moveVideo(v.status, "rework"), now, now, v.id);
    record(ctx, v.id, "rework", admin.id, comment);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  audit(ctx, actorOf(admin, ip), "video_rework", `Видео №${v.id} «${v.title}» — на Доработку: ${comment}`);
  await tellAuthor(ctx, v, "rework", "На Доработку",
    `Видео №${v.id} «${v.title}».\nКомментарий: ${comment}\nНовый файл пришлите ответом на это сообщение. Если поправили только тексты — «Снова на Одобрение» в панели.`, "↩️");
}

/** Отклонить (причина — необязательно). Финально, Видео остаётся в ленте. */
export async function reject(ctx: Ctx, admin: PersonRow, id: number, rawReason: unknown, ip?: string): Promise<void> {
  const v = deciding(ctx, admin, id);
  const reason = decisionComment("rejected", rawReason);
  const now = iso(ctx.now());
  ctx.db.exec("BEGIN");
  try {
    ctx.db.prepare("UPDATE videos SET status = ?, status_at = ?, updated_at = ? WHERE id = ?").run(moveVideo(v.status, "rejected"), now, now, v.id);
    record(ctx, v.id, "rejected", admin.id, reason);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  audit(ctx, actorOf(admin, ip), "video_rejected", `Видео №${v.id} «${v.title}» отклонено${reason ? `: ${reason}` : ""}`);
  await tellAuthor(ctx, v, "rejected", "Отклонено", `Видео №${v.id} «${v.title}».${reason ? `\nПричина: ${reason}` : ""}`, "⛔");
}

/** Оператор отзывает своё Видео до Одобрения. */
export function withdraw(ctx: Ctx, actor: PersonRow, id: number, ip?: string): void {
  const v = visibleVideo(ctx, actor, id);
  if (!canWithdraw(personOf(actor), { authorId: v.author_id, status: v.status })) throw new UserError("Отозвать нельзя: Видео уже одобрено или закрыто");
  const now = iso(ctx.now());
  ctx.db.exec("BEGIN");
  try {
    ctx.db.prepare("UPDATE videos SET status = ?, status_at = ?, updated_at = ? WHERE id = ?").run(moveVideo(v.status, "withdrawn"), now, now, v.id);
    ctx.db.prepare("UPDATE text_jobs SET done_at = ?, error = 'Видео отозвано' WHERE video_id = ? AND done_at IS NULL AND started_at IS NULL").run(now, v.id);
    record(ctx, v.id, "withdrawn", actor.id);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  audit(ctx, actorOf(actor, ip), "video_withdrawn", `Видео №${v.id} «${v.title}» отозвано автором`);
}

/** С Доработки — снова на Одобрение (тексты поправлены, файл тот же). */
export async function resubmit(ctx: Ctx, actor: PersonRow, id: number, ip?: string): Promise<void> {
  const v = visibleVideo(ctx, actor, id);
  if (!canResubmit(personOf(actor), { authorId: v.author_id, status: v.status })) throw new UserError("Видео не на Доработке");
  const now = iso(ctx.now());
  ctx.db.exec("BEGIN");
  try {
    ctx.db.prepare("UPDATE videos SET status = ?, status_at = ?, updated_at = ? WHERE id = ?").run(moveVideo(v.status, "awaiting_approval"), now, now, v.id);
    record(ctx, v.id, "resubmitted", actor.id);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  audit(ctx, actorOf(actor, ip), "video_resubmitted", `Видео №${v.id} «${v.title}»: снова на Одобрение`);
  await announceWaiting(ctx, getVideo(ctx, v.id)!, true);
}

/** После замены файла на Доработке Видео само встаёт в очередь (вызывает replaceFile). */
export async function resubmittedWithFile(ctx: Ctx, actorId: number, videoId: number, version: number): Promise<void> {
  record(ctx, videoId, "resubmitted", actorId, `новый файл, версия ${version}`);
  await announceWaiting(ctx, getVideo(ctx, videoId)!, true);
}

/** «Переписать тексты по новому файлу»: заново расшифровка текущей версии и тексты для всех Площадок. */
export function rewriteByFile(ctx: Ctx, actor: PersonRow, id: number, ip?: string): void {
  const v = visibleVideo(ctx, actor, id);
  if (!canEditTexts(personOf(actor), { authorId: v.author_id, status: v.status })) throw new UserError("Менять тексты этого Видео уже нельзя");
  enqueueTexts(ctx, v.id, { by: actor.id });
  const version = currentFile(ctx, v.id)?.version ?? 1;
  audit(ctx, actorOf(actor, ip), "texts_by_file", `Видео №${v.id} «${v.title}»: «Переписать тексты по новому файлу» (версия ${version})`);
}

/** «Оставить прежние тексты» у Видео в плане выхода: файл заменили, тексты подходят — Публикации выходят (тикет 51). */
export function keepTexts(ctx: Ctx, actor: PersonRow, id: number, fileVersion: unknown, ip?: string): void {
  const v = visibleVideo(ctx, actor, id);
  if (v.status !== "approved" || !canEditTexts(personOf(actor), { authorId: v.author_id, status: v.status })) throw new UserError("Оставлять нечего: Публикации не ждут решения о текстах");
  const version = currentFile(ctx, v.id)?.version ?? 1;
  if (fileVersion !== version) throw fileChanged(version);
  if (ctx.db.prepare("SELECT 1 FROM text_jobs WHERE video_id = ? AND done_at IS NULL").get(v.id)) throw new UserError("ИИ уже пишет тексты — подождите минуту");
  const stale = staleTexts(ctx, v.id);
  if (!stale.length) return;
  acceptTexts(ctx, v.id, version);
  audit(ctx, actorOf(actor, ip), "texts_kept", `Видео №${v.id} «${v.title}»: для файла версии ${version} оставлены прежние тексты (${stale.map((p) => PLATFORM_NAMES[p]).join(", ")})`);
}
