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
