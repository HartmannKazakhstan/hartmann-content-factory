// Потолок расходов Claude (тикеты 45, 46): учёт токенов каждого запроса, траты за месяц по Астане,
// на 80 % — Уведомление Админам, на 100 % — до конца месяца Sonnet 5.6 вместо дорогих моделей и Уведомление.
import { CAP_FALLBACK, CAP_WARN, cappedModel, claudeCost, localMonth, monthIn, monthStart, usd, type Usage } from "../domain/notes.ts";
import { iso, type Ctx } from "./context.ts";
import { notifyAdmins } from "./people.ts";
import { getSection } from "./settings.ts";

/** Потрачено на Claude в этом месяце (по Астане), $. */
export function claudeSpent(ctx: Ctx): number {
  const r = ctx.db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS s FROM ai_usage WHERE at >= ?").get(iso(monthStart(ctx.now()))) as { s: number };
  return r.s;
}

/** Модель для запроса с учётом Потолка. */
export function modelUnderCap(ctx: Ctx, model: string): string {
  if (!model.startsWith("claude-")) return model;
  return cappedModel(model, claudeSpent(ctx), getSection(ctx, "models").claudeCapUsd);
}

/** Записать запрос и, если перешли 80 % или 100 %, — одно Уведомление Админам за месяц на каждый порог. */
export async function recordClaude(ctx: Ctx, o: { task: string; model: string; wanted: string; usage: Usage }): Promise<number> {
  const cost = claudeCost(o.model, o.usage);
  ctx.db
    .prepare("INSERT INTO ai_usage (at, task, model, wanted_model, input_tokens, output_tokens, cost_usd) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(iso(ctx.now()), o.task, o.model, o.wanted, o.usage.input_tokens ?? 0, o.usage.output_tokens ?? 0, cost);
  await checkCap(ctx);
  return cost;
}

async function checkCap(ctx: Ctx): Promise<void> {
  const cap = getSection(ctx, "models").claudeCapUsd;
  const spent = claudeSpent(ctx);
  const month = localMonth(ctx.now());
  for (const level of [100, 80]) {
    if (spent < (cap * level) / 100) continue;
    const fresh = ctx.db.prepare("INSERT OR IGNORE INTO ai_cap_alerts (month, level, at) VALUES (?, ?, ?)").run(month, level, iso(ctx.now())).changes;
    if (!fresh) break; // этот порог уже был — и нижний тоже
    if (level === 100) {
      ctx.db.prepare("INSERT OR IGNORE INTO ai_cap_alerts (month, level, at) VALUES (?, 80, ?)").run(month, iso(ctx.now()));
      await notifyAdmins(ctx, "claude_cap_100", "Потолок расходов Claude достигнут",
        `В ${monthIn(month)} потрачено ${usd(spent)} из ${usd(cap)}. До конца месяца запросы Claude идут на ${CAP_FALLBACK} — поднять Потолок можно в «Модели ИИ».`, "🛑");
    } else {
      await notifyAdmins(ctx, "claude_cap_80", "Расходы Claude — 80 % Потолка",
        `В ${monthIn(month)} потрачено ${usd(spent)} из ${usd(cap)}. На 100 % запросы Claude пойдут на ${CAP_FALLBACK}.`, "💸");
    }
    break;
  }
}

/** Для «Модели ИИ»: сколько потрачено в этом месяце и работает ли замена на Sonnet. */
export function claudeView(ctx: Ctx) {
  const cap = getSection(ctx, "models").claudeCapUsd;
  const spent = claudeSpent(ctx);
  const month = localMonth(ctx.now());
  const r = ctx.db.prepare("SELECT COUNT(*) AS n FROM ai_usage WHERE at >= ?").get(iso(monthStart(ctx.now()))) as { n: number };
  return { month, monthLabel: monthIn(month), spentUsd: Math.round(spent * 100) / 100, capUsd: cap, requests: r.n, capped: spent >= cap, fallback: CAP_FALLBACK, warnAt: CAP_WARN };
}
