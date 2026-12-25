// Идеи → «Все идеи» (тикет 42): Сценарии из Заметок, Подборок и Наших хитов вместе. Только Админы.
import { digestPath } from "../domain/digest-ideas.ts";
import { hitPath } from "../domain/hits.ts";
import { SCENARIO_STATUSES, type ScenarioSource } from "../domain/notes.ts";
import type { Ctx } from "./context.ts";
import { periodOf } from "./digest-scenarios.ts";
import { scenarioItem, type ScenarioRow } from "./notes.ts";

const PAGE = 30;
const SOURCES: ScenarioSource[] = ["note", "digest", "hit"];

type Row = ScenarioRow & { note_text: string | null; video_id: number | null; video_title: string | null; digest_at: string | null };

/** Откуда идея и куда ведёт. Выпуск старше года удалён — ссылки нет, ролики остаются в «По мотивам». */
function origin(ctx: Ctx, s: Row): { label: string; to: string | null } {
  if (s.source === "note") return { label: `Заметка: ${s.note_text ?? ""}`, to: s.note_id ? `/ideas/notes/${s.note_id}` : null };
  if (s.source === "hit") return { label: `Наш хит: ${s.video_title ?? ""}`, to: s.video_id ? hitPath(s.video_id) : null };
  if (s.digest_id === null || s.digest_at === null) return { label: "Подборка", to: null };
  return { label: `Подборка ${periodOf(ctx, { id: s.digest_id, created_at: s.digest_at })}`, to: digestPath(s.digest_id) };
}

/** Новые сверху; непонятный фильтр — как «все». limit растёт кнопкой «Показать ещё». */
export function listIdeas(ctx: Ctx, q: { status?: string; source?: string; limit?: string }) {
  const status = (SCENARIO_STATUSES as string[]).includes(q.status ?? "") ? q.status! : null;
  const source = (SOURCES as string[]).includes(q.source ?? "") ? q.source! : null;
  const limit = Math.min(Math.max(Math.trunc(Number(q.limit)) || PAGE, 1), 1000);
  const where = "WHERE (? IS NULL OR s.status = ?) AND (? IS NULL OR s.source = ?)";
  const args = [status, status, source, source];
  const rows = ctx.db
    .prepare(
      `SELECT s.*, n.text AS note_text, h.video_id, v.title AS video_title, d.created_at AS digest_at FROM scenarios s
         LEFT JOIN notes n ON n.id = s.note_id LEFT JOIN hits h ON h.id = s.hit_id LEFT JOIN videos v ON v.id = h.video_id LEFT JOIN digests d ON d.id = s.digest_id
       ${where} ORDER BY s.created_at DESC, s.id DESC LIMIT ?`,
    )
    .all(...args, limit) as Row[];
  const { n } = ctx.db.prepare(`SELECT COUNT(*) AS n FROM scenarios s ${where}`).get(...args) as { n: number };
  return { total: n, page: PAGE, items: rows.map((s) => ({ ...scenarioItem(s), source: s.source as ScenarioSource, origin: origin(ctx, s) })) };
}
export type IdeasList = ReturnType<typeof listIdeas>;
