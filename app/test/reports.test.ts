// Отчёты аналитики (тикет 37): сроки и периоды, сравнение, «нет данных» вместо нуля, «⏳» и досчёт, «Залетело»,
// разбор ИИ один раз на Публикацию, сводка Админам. ИИ и Telegram — заглушки, наружу ничего не уходит.
import { beforeEach, describe, expect, it } from "vitest";
import { compareDays, dueReport, fmtPct, median, parseReview, periodFor, previousPeriod, reviewPrompt, totalCell, type ReportData } from "../src/domain/report.ts";
import { defaultSettings } from "../src/domain/settings.ts";
import type { Platform } from "../src/domain/types.ts";
import { addDays } from "../src/platforms/stats.ts";
import { buildReport, reportsTick } from "../src/services/reports.ts";
import { makeCtx, type T } from "./helpers.ts";

const S = defaultSettings().report;
const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:00`);

describe("сроки и периоды", () => {
  it("дневной: каждый день с 09:00, за позавчера", () => {
    expect(dueReport("daily", S, at("2026-12-25", "08:59"))).toBeNull();
    expect(dueReport("daily", S, at("2026-12-25", "09:00"))).toEqual({ period: { from: "2026-12-23", to: "2026-12-23" }, minutesLate: 0 });
    expect(dueReport("daily", { ...S, daily: { enabled: false, time: "09:00" } }, at("2026-12-25", "12:00"))).toBeNull();
  });

  it("недельный: в понедельник за прошлую неделю; простой в понедельник — во вторник; другой день недели — из Настроек", () => {
    const week = { from: "2026-12-21", to: "2026-12-27" };
    expect(dueReport("weekly", S, at("2026-12-27", "23:00"))).toBeNull();
    expect(dueReport("weekly", S, at("2026-12-28", "09:30"))!.period).toEqual(week);
    expect(dueReport("weekly", S, at("2026-12-29", "09:30"))!.period).toEqual(week);
    expect(dueReport("weekly", S, at("2026-12-30", "09:30"))).toBeNull();
    const sunday = { ...S, weekly: { ...S.weekly, weekday: 7 } };
    // Выпуск воскресенья, пропущенный до понедельника, — всё та же неделя, а не следующая.
    expect(dueReport("weekly", sunday, at("2026-12-28", "09:30"))!.period).toEqual({ from: "2026-12-14", to: "2026-12-20" });
  });

  it("месячный: 3-го числа за прошлый месяц, через границу года", () => {
    expect(dueReport("monthly", S, at("2027-01-02", "12:00"))).toBeNull();
    const p = dueReport("monthly", S, at("2027-01-03", "10:00"))!.period;
    expect(p).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(previousPeriod("monthly", p)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(periodFor("monthly", "2027-03-03")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
  });
});

describe("сравнение", () => {
  it("NULL — нет данных: не ноль и не повод для процента", () => {
    expect(compareDays([null], [5])).toEqual({ v: null, base: null, cmp: null, pct: null });
    expect(compareDays([5], [null])).toEqual({ v: 5, base: null, cmp: null, pct: null });
    expect(compareDays([0], [4]).pct).toBe(-100);
    expect(compareDays([4], [0]).pct).toBeNull();
  });

  it("неполный период сравнивается с теми же днями прошлого", () => {
    expect(compareDays([10, 20, null], [10, 10, 100])).toEqual({ v: 30, base: 20, cmp: 30, pct: 50 });
    expect(compareDays([10, 20, null], [null, 10, 100]).pct).toBeNull();
    // Месяцы разной длины целиком: сумма против суммы.
    expect(compareDays([1, 1, 1], [1, 1])).toMatchObject({ v: 3, base: 2, pct: 50 });
  });

  it("итог: процент только по Площадкам, где есть с чем сравнить", () => {
    expect(totalCell([compareDays([100], [50]), compareDays([900], [null]), compareDays([null], [70])])).toEqual({ v: 1000, base: 50, cmp: 100, pct: 100 });
  });

  it("медиана и подпись процента", () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect([fmtPct(32), fmtPct(-3), fmtPct(0), fmtPct(null), fmtPct(7700)]).toEqual([" ↑32%", " ↓3%", " →0%", "", " ↑ больше чем в 10 раз"]);
  });

  it("ответ ИИ: тире убираются, не больше 3 причин; меньше 2 или без совета — ошибка", () => {
    expect(parseReview({ reasons: ["Тема — понятная", "б", "в", "г"], advice: "Снимай – чаще" })).toEqual({ reasons: ["Тема, понятная", "б", "в"], advice: "Снимай, чаще" });
    expect(() => parseReview({ reasons: ["одна"], advice: "x" })).toThrow();
    expect(() => parseReview({ reasons: ["а", "б"], advice: "" })).toThrow();
  });
});

describe("выпуск", () => {
  let t: T;
  let clock: Date;
  let ai: () => { status: number; body: any };
  let prompts: string[];

  const connect = (p: Platform) => t.db.prepare("INSERT INTO platform_connections (platform, status, account, account_id, updated_at) VALUES (?, 'connected', ?, ?, '')").run(p, p, p);
  const day = (p: Platform, d: string, v: { views?: number | null; gained?: number | null; lost?: number | null; reach?: number | null }) =>
    t.db.prepare("INSERT OR REPLACE INTO stat_days (platform, day, gained, lost, views, reach, updated_at) VALUES (?, ?, ?, ?, ?, ?, '')").run(p, d, v.gained ?? null, v.lost ?? null, v.views ?? null, v.reach ?? null);
  const followers = (p: Platform, d: string, n: number) => t.db.prepare("INSERT INTO stat_followers VALUES (?, ?, ?, '')").run(p, d, n);
  const publish = (p: Platform, d: string, title = "Ролик") => {
    const v = t.db.prepare("INSERT INTO videos (author_id, source, status, status_at, title, comment, transcript, created_at, updated_at) VALUES (1, 'panel', 'completed', '', ?, 'акция', 'речь', '', '')").run(title).lastInsertRowid;
    return Number(t.db.prepare("INSERT INTO publications (video_id, platform, status, scheduled_at, external_id, published_at, created_at, updated_at) VALUES (?, ?, 'published', '', 'x', ?, '', '')").run(v, p, at(d, "12:00").toISOString()).lastInsertRowid);
  };
  const snap = (id: number, p: Platform, d: string, views: number | null, source: string | null = null) =>
    t.db.prepare("INSERT INTO stat_posts (publication_id, taken_on, platform, external_id, views, source_updated_at, taken_at) VALUES (?, ?, ?, 'x', ?, ?, '')").run(id, d, p, views, source);
  /** Ночной сбор дня закончен (05:02 по Астане). */
  const collected = (d: string, ps: Platform[], status = "ok") =>
    ps.forEach((p) => t.db.prepare("INSERT OR REPLACE INTO stat_runs (platform, taken_on, status, started_at, finished_at) VALUES (?, ?, ?, '', ?)").run(p, d, status, at(d, "05:02").toISOString()));
  const report = (kind = "daily") => {
    const r = t.db.prepare("SELECT * FROM reports WHERE kind = ? ORDER BY id DESC LIMIT 1").get(kind) as any;
    return r && { ...r, data: JSON.parse(r.data) as ReportData };
  };
  const row = (d: ReportData, p: Platform) => d.rows.find((r) => r.platform === p)!;
  const count = (table: string) => (t.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  beforeEach(() => {
    t = makeCtx({ env: { ANTHROPIC_API_KEY: "k" } });
    clock = at("2026-12-25", "09:00");
    t.ctx.now = () => clock;
    prompts = [];
    const text = JSON.stringify({ reasons: ["Цифра в первой фразе.", "Короткий ролик."], advice: "Начни с цифры." });
    ai = () => ({ status: 200, body: { id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 300 } } });
    t.ctx.fetch = (async (url: any, init?: RequestInit) => {
      expect(String(url)).toContain("api.anthropic.com");
      prompts.push(JSON.parse(String(init!.body)).messages[0].content);
      const r = ai();
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    t.db.prepare("INSERT INTO people (id, role, display_name, telegram_id) VALUES (1, 'admin', 'Админ', 501), (2, 'operator', 'Оператор', 502)").run();
  });

  it("дневной: ждёт ночной сбор, выходит один раз, сводка с кнопкой — только Админу", async () => {
    connect("instagram");
    day("instagram", "2026-12-22", { views: 400, gained: 1, lost: 1 });
    day("instagram", "2026-12-23", { views: 600, gained: 5, lost: 0 });
    followers("instagram", "2026-12-25", 8355);
    const id = publish("instagram", "2026-12-23", "Соседи");
    snap(id, "instagram", "2026-12-25", 2846);
    expect(await reportsTick(t.ctx)).toEqual([]); // сбора за сегодня ещё нет
    collected("2026-12-25", ["instagram"]);
    expect(await reportsTick(t.ctx)).toHaveLength(1);
    expect(await reportsTick(t.ctx)).toEqual([]);
    expect(t.telegram.outbox).toHaveLength(1);
    const m = t.telegram.outbox[0]!;
    expect(m.chatId).toBe(501);
    expect(m.button).toEqual({ text: "Открыть в панели", url: "https://content.test/notifications" });
    expect(m.text).toContain("📊 Отчёт за 23.12 (ср) · сравнение с 22.12");
    expect(m.text).toContain("Instagram: 👥 8 355 (+5/−0) · 👁 600 ↑50%");
    expect(m.text).toContain("🏆 Лучшая: «Соседи»");
    expect(m.text).toContain("для сравнения есть 0 из 5");
    expect(m.text).toContain("1. Цифра в первой фразе.");
    expect(m.text).toContain("Совет: Начни с цифры.");
    expect(m.text).not.toContain("⏳");
    expect(t.db.prepare("SELECT person_id, kind, ref, telegram_at IS NOT NULL AS sent FROM notifications").all()).toEqual([{ person_id: 1, kind: "report_ready", ref: "daily:2026-12-23", sent: 1 }]);
    expect(report().complete).toBe(1);
    expect(t.db.prepare("SELECT task, model FROM ai_usage").all()).toEqual([{ task: "report", model: "claude-opus-5-6" }]);
  });

  it("сбор не закончился за 2 часа — Отчёт выходит с тем, что есть", async () => {
    connect("facebook");
    followers("facebook", "2026-12-24", 183);
    collected("2026-12-25", ["facebook"], "partial");
    clock = at("2026-12-25", "10:59");
    expect(await reportsTick(t.ctx)).toEqual([]);
    clock = at("2026-12-25", "11:00");
    expect(await reportsTick(t.ctx)).toHaveLength(1);
  });

  it("YouTube отстал: «⏳», потом досчёт без нового Уведомления; подписчики остаются на утро выпуска", async () => {
    connect("youtube"); connect("facebook");
    day("youtube", "2026-12-22", { views: 160, gained: 0, lost: 1 });
    day("facebook", "2026-12-22", { views: 32, gained: 0, lost: 0 });
    day("facebook", "2026-12-23", { views: 4, gained: 0, lost: 0 });
    followers("youtube", "2026-12-25", 679);
    collected("2026-12-25", ["youtube", "facebook"]);
    await reportsTick(t.ctx);
    const text = t.telegram.outbox[0]!.text;
    expect(text).toContain("YouTube: 👥 679 · 👁 ⏳");
    expect(text).toContain("👁 4 ↓88% ⏳"); // итог сравнивает только Facebook
    expect(text).toContain("⏳ Данные неполные: YouTube.");
    expect(text).toContain("Публикаций за этот день не было.");
    expect(report().complete).toBe(0);
    expect(row(report().data, "youtube").views.v).toBeNull();

    clock = at("2026-12-26", "05:10"); // до выпуска следующего Отчёта
    day("youtube", "2026-12-23", { views: 200, gained: 2, lost: 0 });
    followers("youtube", "2026-12-26", 681);
    collected("2026-12-26", ["youtube", "facebook"]);
    expect(await reportsTick(t.ctx)).toHaveLength(1);
    const r = report();
    expect(r.complete).toBe(1);
    expect(row(r.data, "youtube")).toMatchObject({ followers: 679, pending: false, views: { v: 200, pct: 25 } });
    expect(t.telegram.outbox).toHaveLength(1);
    expect(await reportsTick(t.ctx)).toEqual([]);
  });

  it("цифры так и не пришли — через 10 дней Отчёт окончательный, «нет данных» остаётся", async () => {
    connect("youtube"); connect("facebook");
    day("youtube", "2026-12-22", { views: 160 });
    day("facebook", "2026-12-23", { views: 4 });
    collected("2026-12-25", ["youtube", "facebook"]);
    await reportsTick(t.ctx);
    t.db.prepare("UPDATE settings SET value = value").run();
    clock = at("2027-01-03", "05:10");
    collected("2027-01-03", ["youtube", "facebook"]);
    await reportsTick(t.ctx);
    expect(report().complete).toBe(1);
    expect(row(report().data, "youtube").views.v).toBeNull();
  });

  it("недельный выходит в понедельник; дни, которых ещё нет, из сравнения уходят у обеих недель", async () => {
    connect("instagram");
    for (let i = 0; i < 7; i++) day("instagram", addDays("2026-12-14", i), { views: i === 6 ? 5000 : 100, gained: 1, lost: 0 });
    for (let i = 0; i < 6; i++) day("instagram", addDays("2026-12-21", i), { views: 150, gained: 2, lost: 0 });
    collected("2026-12-28", ["instagram"]);
    clock = at("2026-12-28", "09:30");
    const lines = await reportsTick(t.ctx);
    expect(lines).toEqual(expect.arrayContaining(["вышел Отчёт за неделю 21.12-27.12 · сравнение с 14.12-20.12"]));
    const r = row(report("weekly").data, "instagram");
    expect(r).toMatchObject({ pending: true, views: { v: 900, base: 600, pct: 50 }, gained: { v: 12 } });
  });

  it("Threads: только чистый прирост по снимкам; нет снимка — нет прироста", () => {
    connect("threads");
    followers("threads", "2026-12-24", 503); followers("threads", "2026-12-25", 504);
    day("threads", "2026-12-24", { views: 0 });
    clock = at("2026-12-26", "09:00");
    const a = row(buildReport(t.ctx, "daily", { from: "2026-12-24", to: "2026-12-24" }), "threads");
    expect(a).toMatchObject({ netOnly: true, net: { v: 1, pct: null }, gained: { v: null }, views: { v: 0 } });
    expect(row(buildReport(t.ctx, "daily", { from: "2026-12-23", to: "2026-12-23" }), "threads").net.v).toBeNull();
  });

  it("TikTok: просмотры за день — разница обновлений Buffer; начало неизвестно или обновления не было — нет данных", () => {
    connect("tiktok");
    const old = publish("tiktok", "2026-12-22");
    const fresh = publish("tiktok", "2026-12-24");
    snap(old, "tiktok", "2026-12-24", 600, "2026-12-24T03:50:00Z"); // первый снимок — уже с просмотрами
    snap(old, "tiktok", "2026-12-25", 600, "2026-12-24T03:50:00Z");
    clock = at("2026-12-26", "09:00");
    const view = (d: string) => row(buildReport(t.ctx, "daily", { from: d, to: d }), "tiktok");
    expect(view("2026-12-23").views.v).toBeNull(); // до 24.12 сервис не снимал
    expect(view("2026-12-24")).toMatchObject({ pending: true, views: { v: null } }); // Buffer ещё не обновил
    snap(old, "tiktok", "2026-12-26", 650, "2026-12-25T03:50:00Z");
    snap(fresh, "tiktok", "2026-12-26", 300, "2026-12-25T03:50:00Z");
    expect(view("2026-12-24")).toMatchObject({ pending: false, views: { v: 350 }, posts: { v: 1 } });
  });

  it("«Залетело»: порог к медиане прежних Публикаций той же Площадки на 2-е сутки, от 5 штук", async () => {
    connect("instagram");
    followers("instagram", "2026-12-25", 1);
    day("instagram", "2026-12-23", { views: 1, gained: 0, lost: 0 });
    for (const [i, v] of [100, 200, 300, 400, 90_000].entries()) {
      const id = publish("instagram", `2026-12-0${i + 1}`);
      snap(id, "instagram", `2026-12-0${i + 3}`, v);
      snap(id, "instagram", "2026-12-20", 1_000_000); // поздние просмотры медиану не трогают
    }
    publish("threads", "2026-12-02");
    const hit = publish("instagram", "2026-12-23", "Хит");
    snap(hit, "instagram", "2026-12-25", 900);
    collected("2026-12-25", ["instagram"]);
    await reportsTick(t.ctx);
    const d = report().data;
    expect(d.posts[0]).toMatchObject({ median: 300, sample: 5, ratio: 3, viral: true });
    expect(d.focus).toEqual({ viral: true, ids: [hit] });
    expect(t.telegram.outbox[0]!.text).toContain("🚀 Залетело: «Хит»\nInstagram, 900 просмотров на 2-е сутки, ×3 к обычному");
    expect(prompts[0]).toContain("Просмотры: 900, обычно 300");
    // Порог из Настроек: ×3 ещё проходит, а при 899 — уже лучшая с пометкой.
    t.db.prepare("UPDATE stat_posts SET views = 899 WHERE publication_id = ? AND taken_on = '2026-12-25'").run(hit);
    expect(buildReport(t.ctx, "daily", { from: "2026-12-23", to: "2026-12-23" }, { factor: 3 }).focus).toEqual({ viral: false, ids: [hit] });
  });

  it("разбор ИИ один на Публикацию: недельный берёт готовый; сбой не держит Отчёт, повтор ночью, не больше 3 попыток", async () => {
    connect("instagram");
    followers("instagram", "2026-12-25", 1);
    day("instagram", "2026-12-23", { views: 1, gained: 0, lost: 0 });
    const id = publish("instagram", "2026-12-23");
    snap(id, "instagram", "2026-12-25", 10);
    collected("2026-12-25", ["instagram"]);
    const good = ai;
    ai = () => ({ status: 401, body: { type: "error", error: { type: "authentication_error", message: "bad key" } } });
    await reportsTick(t.ctx);
    expect(t.telegram.outbox[0]!.text).toContain("Разбор ИИ пока не получился");
    expect(report().complete).toBe(0);
    expect(prompts).toHaveLength(1);
    await reportsTick(t.ctx); // в тот же день не повторяем
    expect(prompts).toHaveLength(1);
    ai = good;
    clock = at("2026-12-26", "05:10");
    collected("2026-12-26", ["instagram"]);
    await reportsTick(t.ctx);
    expect(prompts).toHaveLength(2);
    expect(report().complete).toBe(1);
    clock = at("2026-12-28", "09:30");
    collected("2026-12-28", ["instagram"]);
    await reportsTick(t.ctx);
    expect(prompts).toHaveLength(2);
    expect(t.telegram.outbox.find((m) => m.text.includes("за неделю"))!.text).toContain("Цифра в первой фразе.");
    // Попытки кончились — больше не платим.
    t.db.prepare("UPDATE post_reviews SET reasons = NULL, attempts = 3").run();
    t.db.prepare("DELETE FROM reports WHERE kind = 'weekly'").run();
    await reportsTick(t.ctx);
    expect(prompts).toHaveLength(2);
  });

  it("нет ни одной цифры — выпуска нет; выключенный вид не выходит; галочка Telegram снята — только лента", async () => {
    expect(await reportsTick(t.ctx)).toEqual([]);
    expect(count("reports")).toBe(0);
    connect("facebook");
    followers("facebook", "2026-12-25", 183);
    collected("2026-12-25", ["facebook"]);
    t.db.prepare("UPDATE people SET notify_telegram = '{\"report_ready\":false}' WHERE id = 1").run();
    await reportsTick(t.ctx);
    expect(count("notifications")).toBe(1);
    expect(t.telegram.outbox).toHaveLength(0);
  });

  it("запрос к ИИ: нет цифры — нет строки; тире в материале нет", () => {
    const p = reviewPrompt({
      platform: "threads", title: "Т", text: "Раз — два", comment: "", transcript: "", publishedAt: at("2026-12-23", "20:26"), durationSec: 30, viral: false, ratio: null, sample: 0,
      numbers: { views: 16, reach: null, engagement: 0, avgWatchSec: null }, usual: { views: null, reach: null, engagement: null, avgWatchSec: null },
    });
    expect(p).toContain("среда, 20:26 по Астане");
    expect(p).toContain("речи в видео нет");
    expect(p).not.toContain("Охват");
    expect(p).not.toMatch(/[—–]/);
  });
});
