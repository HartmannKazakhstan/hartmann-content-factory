// Календарь выхода (тикет 31): неделя по дням и Площадкам — Публикации, Видео, ждущие Одобрения (ориентир), свободные Слоты.
// Ничего не меняет: только читает. Перенос — moveToTime в publications.ts.
import type { PublicationStatus } from "../domain/publication.ts";
import { PLATFORM_NAMES } from "../domain/settings.ts";
import { localDayStart, localParts, pickPublishTime, slotMoments, weekStart, type TimeChoice } from "../domain/slots.ts";
import { PLATFORMS, type Platform } from "../domain/types.ts";
import { iso, type Ctx } from "./context.ts";
import type { PersonRow } from "./people.ts";
import { canMove, type PublicationRow } from "./publications.ts";
import { getSection } from "./settings.ts";
import { textOnHold } from "./text-versions.ts";
import { platformsOf } from "./texts.ts";
import type { VideoRow } from "./videos.ts";

const DAY_MS = 86_400_000;
const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const SHORT: Record<Platform, string> = { youtube: "YT", instagram: "IG", tiktok: "TT", telegram: "TG", facebook: "FB", threads: "TH" };

/** Вид на Календаре: Запланирована, Ждёт (Одобрения или подключения), Вышла, Ошибка. */
export type CalKind = "pl" | "wt" | "ok" | "er";

const KIND: Record<Exclude<PublicationStatus, "cancelled">, [CalKind, string]> = {
  scheduled: ["pl", ""],
  publishing: ["pl", "выходит"],
  waiting_connection: ["wt", "ждёт подключения"],
  published: ["ok", "вышла"],
  deleted: ["ok", "удалена"],
  error: ["er", "ошибка"],
};

export type CalItem = {
  id: number | null; // null — ориентир для Видео, ждущего Одобрения
  videoId: number | null; // null — чужое Видео (Оператор видит только «занято»)
  title: string;
  platform: Platform;
  at: string;
  day: number;
  time: string;
  kind: CalKind;
  label: string;
  canMove: boolean;
};

/** Неделя, в которую попадает `weekIso` (любой день, «ГГГГ-ММ-ДД»), или текущая. */
export function calendarWeek(ctx: Ctx, viewer: PersonRow, weekIso?: string) {
  const now = ctx.now();
  const anchor = weekIso && /^\d{4}-\d{2}-\d{2}$/.test(weekIso) ? new Date(`${weekIso}T12:00:00+05:00`) : now;
  const from = weekStart(Number.isNaN(anchor.getTime()) ? now : anchor);
  const to = from + 7 * DAY_MS;
  const today = localDayStart(now);
  const admin = viewer.role === "admin";
  const settings = getSection(ctx, "platforms");
  const dayOf = (t: number) => Math.floor((t - from) / DAY_MS);

  const rows = ctx.db.prepare(`SELECT p.*, v.title AS v_title, v.author_id AS v_author, v.status AS v_status,
      p.status = 'scheduled' AND p.external_id IS NULL AND ${textOnHold("p")} AS waits_texts FROM publications p
    JOIN videos v ON v.id = p.video_id WHERE p.status != 'cancelled' AND p.scheduled_at >= ? AND p.scheduled_at < ? ORDER BY p.scheduled_at, p.id`)
    .all(iso(new Date(from)), iso(new Date(to))) as (PublicationRow & { v_title: string; v_author: number; v_status: VideoRow["status"]; waits_texts: number })[];

  const items: CalItem[] = rows.map((r) => {
    const at = new Date(r.scheduled_at);
    const mine = admin || r.v_author === viewer.id;
    const [kind, label0] = KIND[r.status as Exclude<PublicationStatus, "cancelled">];
    const label = r.waits_texts ? "ждёт тексты" : r.status === "scheduled" && r.attempts > 0 ? "повтор" : label0;
    return {
      id: mine ? r.id : null,
      videoId: mine ? r.video_id : null,
      title: mine ? r.v_title : "занято",
      platform: r.platform,
      at: r.scheduled_at,
      day: dayOf(at.getTime()),
      time: localParts(at).time,
      kind: r.waits_texts ? "wt" : kind,
      label,
      canMove: mine && canMove(viewer, { id: r.video_id, author_id: r.v_author, status: r.v_status } as VideoRow, r),
    };
  });

  // Ждут Одобрения: ориентир — где встанут, если одобрить сейчас (по очереди, старейшее первым; занятые пропускаем).
  const queue = (ctx.db.prepare("SELECT * FROM videos WHERE status = 'awaiting_approval' ORDER BY status_at, id").all() as VideoRow[])
    .filter((v) => admin || v.author_id === viewer.id);
  const taken = new Map<Platform, Date[]>();
  const takenOf = (p: Platform) => {
    if (!taken.has(p)) {
      taken.set(p, (ctx.db.prepare("SELECT scheduled_at FROM publications WHERE platform = ? AND status != 'cancelled'").all(p) as { scheduled_at: string }[])
        .map((r) => new Date(r.scheduled_at)));
    }
    return taken.get(p)!;
  };
  for (const v of queue) {
    if (v.time_kind !== "next_slot" && !(v.time_kind === "exact" && v.time_at)) continue; // «Сейчас» — в момент Одобрения
    const choice: TimeChoice = v.time_kind === "exact" ? { kind: "exact", at: new Date(v.time_at!) } : { kind: "next_slot" };
    for (const p of platformsOf(v)) {
      const at = pickPublishTime(choice, settings[p].slots, takenOf(p), now);
      if (choice.kind === "next_slot") takenOf(p).push(at);
      if (at.getTime() < from || at.getTime() >= to) continue;
      items.push({
        id: null, videoId: v.id, title: v.title, platform: p, at: iso(at), day: dayOf(at.getTime()), time: localParts(at).time,
        kind: "wt", label: "ждёт", canMove: false,
      });
    }
  }
  items.sort((a, b) => a.at.localeCompare(b.at));

  // Площадки: включённые, и те, у кого на этой неделе что-то есть.
  const used = new Set(items.map((i) => i.platform));
  const platforms = PLATFORMS.filter((p) => settings[p].enabled || used.has(p)).map((p) => ({
    id: p, short: SHORT[p], name: PLATFORM_NAMES[p], slots: settings[p].enabled ? settings[p].slots : [],
  }));

  // Слоты недели: свободный — нет Публикации в этот момент и он ещё впереди.
  const busy = new Set(items.map((i) => `${i.platform}|${i.at}`));
  const free: { platform: Platform; at: string; day: number; time: string }[] = [];
  let total = 0;
  for (const p of platforms) {
    for (const t of slotMoments(p.slots, from, 7)) {
      total++;
      const at = iso(new Date(t));
      if (t > now.getTime() && !busy.has(`${p.id}|${at}`)) free.push({ platform: p.id, at, day: dayOf(t), time: localParts(new Date(t)).time });
    }
  }

  const days = Array.from({ length: 7 }, (_, i) => {
    const d = from + i * DAY_MS;
    const x = localParts(new Date(d));
    return { key: x.key, date: x.date, weekday: WEEKDAYS[i]!, today: d === today, past: d < today };
  });
  const own = (i: CalItem) => i.id !== null;
  return {
    week: days[0]!.key,
    prevWeek: localParts(new Date(from - 7 * DAY_MS)).key,
    nextWeek: localParts(new Date(to)).key,
    days,
    platforms,
    items,
    free,
    stats: {
      scheduled: items.filter((i) => own(i) && (i.kind === "pl" || (i.kind === "wt" && i.id !== null))).length,
      awaiting: queue.length,
      freeSlots: free.length,
      totalSlots: total,
      publishedToday: (ctx.db.prepare(`SELECT COUNT(*) AS n FROM publications p JOIN videos v ON v.id = p.video_id
        WHERE p.status = 'published' AND p.published_at >= ? AND p.published_at < ? AND (? OR v.author_id = ?)`)
        .get(iso(new Date(today)), iso(new Date(today + DAY_MS)), admin ? 1 : 0, viewer.id) as { n: number }).n,
    },
  };
}
