// Выбор времени выхода по Слотам (тикет 09, п. 5).
// Время в Казахстане — UTC+5 круглый год.
export const KZ_OFFSET_MIN = 5 * 60;

export type TimeChoice = { kind: "now" } | { kind: "exact"; at: Date } | { kind: "next_slot" };

/**
 * @param slots  часы выхода Площадки «HH:MM» по местному времени; пусто — у Площадки нет Слотов
 * @param taken  уже занятые моменты выхода на этой Площадке
 * @param now    момент, когда Видео стало можно выпускать («Готово» или Одобрение)
 */
export function pickPublishTime(
  choice: TimeChoice,
  slots: string[],
  taken: Date[],
  now: Date,
  offsetMin = KZ_OFFSET_MIN,
): Date {
  if (choice.kind === "now") return now;
  if (choice.kind === "exact") return choice.at.getTime() <= now.getTime() ? now : choice.at; // прошло — сразу
  if (slots.length === 0) return now;

  const takenSet = new Set(taken.map((d) => d.getTime()));
  const minutes = slots.map(parseHHMM).sort((a, b) => a - b);
  const localNow = new Date(now.getTime() + offsetMin * 60_000);
  const dayStartUtc = Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate()) - offsetMin * 60_000;

  // Слоты на сегодня заняты → следующие дни, без лимита (на практике хватает года).
  for (let day = 0; day < 366; day++) {
    for (const m of minutes) {
      const t = dayStartUtc + day * 86_400_000 + m * 60_000;
      if (t > now.getTime() && !takenSet.has(t)) return new Date(t);
    }
  }
  throw new Error("Свободный Слот не найден за год");
}

function parseHHMM(s: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!m) throw new Error(`Слот «${s}» должен быть в виде ЧЧ:ММ`);
  return Number(m[1]) * 60 + Number(m[2]);
}

// ---------- Календарь и перенос (тикет 31)

const DAY_MS = 86_400_000;

/** Полночь местного дня, в который попадает момент `at` (UTC-время этой полуночи). */
export function localDayStart(at: Date, offsetMin = KZ_OFFSET_MIN): number {
  const local = new Date(at.getTime() + offsetMin * 60_000);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - offsetMin * 60_000;
}

/** Начало недели (понедельник, 00:00 по местному времени), в которую попадает `at`. */
export function weekStart(at: Date, offsetMin = KZ_OFFSET_MIN): number {
  const day = localDayStart(at, offsetMin);
  const weekday = (new Date(day + offsetMin * 60_000).getUTCDay() + 6) % 7; // пн = 0
  return day - weekday * DAY_MS;
}

/** Местные «ДД.ММ» и «ЧЧ:ММ» момента. */
export function localParts(at: Date, offsetMin = KZ_OFFSET_MIN): { date: string; time: string; key: string } {
  const l = new Date(at.getTime() + offsetMin * 60_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${p(l.getUTCDate())}.${p(l.getUTCMonth() + 1)}`,
    time: `${p(l.getUTCHours())}:${p(l.getUTCMinutes())}`,
    key: `${l.getUTCFullYear()}-${p(l.getUTCMonth() + 1)}-${p(l.getUTCDate())}`,
  };
}

/** Все моменты Слотов Площадки за `days` дней, начиная с полуночи `fromDay`. */
export function slotMoments(slots: string[], fromDay: number, days: number): number[] {
  const minutes = slots.map(parseHHMM).sort((a, b) => a - b);
  const out: number[] = [];
  for (let d = 0; d < days; d++) for (const m of minutes) out.push(fromDay + d * DAY_MS + m * 60_000);
  return out;
}

/** Свободные Слоты Площадки впереди: позже `now`, не заняты, не дальше `days` дней, не больше `limit`. */
export function freeSlotsAhead(slots: string[], taken: Date[], now: Date, days = 14, limit = 12, offsetMin = KZ_OFFSET_MIN): Date[] {
  const takenSet = new Set(taken.map((d) => d.getTime()));
  return slotMoments(slots, localDayStart(now, offsetMin), days + 1)
    .filter((t) => t > now.getTime() && !takenSet.has(t))
    .slice(0, limit)
    .map((t) => new Date(t));
}

/** Не раньше чем через минуту: перенос не должен выпускать Публикацию сразу (урок тикета 30). */
export const MOVE_MIN_AHEAD_MS = 60_000;
export const MOVE_MAX_AHEAD_MS = 366 * DAY_MS;

/** Почему нельзя перенести на `to` (или null — можно). `taken` — занятые моменты этой Площадки, кроме самой Публикации. */
export function moveProblem(to: Date, taken: Date[], now: Date): string | null {
  if (Number.isNaN(to.getTime())) return "Не понял время переноса";
  if (to.getTime() < now.getTime() + MOVE_MIN_AHEAD_MS) return "Это время уже прошло — выберите позже";
  if (to.getTime() > now.getTime() + MOVE_MAX_AHEAD_MS) return "Слишком далеко — не больше года вперёд";
  if (to.getTime() % 60_000 !== 0) return "Время переноса — с точностью до минуты";
  if (taken.some((d) => d.getTime() === to.getTime())) return "Это время уже занято другой Публикацией этой Площадки";
  return null;
}
