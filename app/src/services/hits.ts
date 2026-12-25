// Наши хиты (тикет 47): Отчёт нашёл залетевшее или лучшее за неделю Видео — запомнить и поставить Сценарии в очередь.
// Повторов нет: «Залетело» — один раз на Видео, лучшее — один раз на неделю (уникальные индексы в базе).
import { HIT_COUNT, hitLine, hitPath, type HitKind } from "../domain/hits.ts";
import type { ReportData, ReportPost } from "../domain/report.ts";
import { audit } from "./audit.ts";
import { iso, type Ctx } from "./context.ts";

const focusPosts = (d: ReportData) => d.focus.ids.flatMap((id) => d.posts.find((p) => p.publicationId === id) ?? []);

/** Вызывается в одной транзакции с записью выпуска, а при досчёте — если лучшая или «залетевшая» нашлась позже. */
export function noteHits(ctx: Ctx, d: ReportData): void {
  const posts = focusPosts(d);
  const add = (kind: HitKind, p: ReportPost) => {
    const now = iso(ctx.now());
    const r = ctx.db
      .prepare(
        `INSERT INTO hits (kind, video_id, period_from, period_to, publication_id, platform, views_day2, ratio, sample, factor, viral, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
      .run(kind, p.videoId, d.from, d.to, p.publicationId, p.platform, p.viewsDay2, p.ratio, p.sample, d.factor, p.viral ? 1 : 0, now);
    if (!r.changes) return;
    ctx.db.prepare("INSERT INTO hit_jobs (hit_id, want, created_at) VALUES (?, ?, ?)").run(r.lastInsertRowid, HIT_COUNT[kind], now);
    audit(ctx, { id: null, name: "Сервис" }, "hit_found", `Видео №${p.videoId} «${p.title}»: ${kind === "viral" ? "залетело" : "лучшее за неделю"}, ИИ пишет Сценарии`);
  };
  if (d.focus.viral) for (const p of posts) add("viral", p); // по убыванию: на Видео остаётся лучшая Площадка
  if (d.kind === "weekly" && posts[0]) add("weekly", posts[0]);
}

/** Строки под «Залетело» в сводке: Сценарии по главному Видео и ссылка на остальные залетевшие. */
export function hitLines(ctx: Ctx, d: ReportData): string[] {
  const posts = focusPosts(d);
  const top = posts[0];
  if (!top) return [];
  const url = (id?: number) => `${ctx.config.publicUrl}${hitPath(id)}`;
  const row = (kind: HitKind) =>
    ctx.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM scenarios s WHERE s.hit_id = h.id AND s.status <> 'rejected') AS ready,
                (SELECT SUM(j.want) FROM hit_jobs j WHERE j.hit_id = h.id AND j.done_at IS NULL) AS want
         FROM hits h WHERE h.kind = ? AND ${kind === "viral" ? "h.video_id" : "h.period_from"} = ?`,
      )
      .get(kind, kind === "viral" ? top.videoId : d.from) as { ready: number; want: number | null } | undefined;
  const out: string[] = [];
  for (const kind of ["viral", "weekly"] as const) {
    if (kind === "viral" ? !d.focus.viral : d.kind !== "weekly") continue;
    const h = row(kind);
    const count = h ? h.ready + (h.want ?? 0) : 0;
    if (count) out.push(hitLine({ kind, count, writing: !!h!.want, url: url(top.videoId) }));
  }
  if (new Set(d.focus.viral ? posts.map((p) => p.videoId) : []).size > 1) out.push(`🎬 По остальным залетевшим сценарии тоже есть: ${url()}`);
  return out;
}
