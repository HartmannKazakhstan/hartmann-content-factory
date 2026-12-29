// Подборка идей (тикет 41): расписание, разбор и Сценарии ИИ, сводка Админам, «Ещё идеи», «Собрать сейчас» раз в сутки,
// хранение год. Сборщики, Claude, CDN и Telegram — заглушки.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { migrations } from "../src/db/migrations.ts";
import { migrate, openDb } from "../src/db/index.ts";
import { digestPeriod, digestSummary, nextDigestAt, parseDigestReviews, shortNum, videoTitle } from "../src/domain/digest-ideas.ts";
import { defaultSettings, type Topic } from "../src/domain/settings.ts";
import { cleanupDigests, resetStaleDigestJobs, runNextDigestJob } from "../src/services/digest-scenarios.ts";
import { digestSchedule, digestView, enqueueDigest, runNextDigest } from "../src/services/digests.ts";
import { Browser, makeApp, makeCtx, type T } from "./helpers.ts";

const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:00`);

describe("правила", () => {
  const s = { enabled: true, everyDays: 3 as const, time: "10:00" };
  const since = at("2026-12-20", "00:00");
  const next = (now: Date, x: Partial<{ lastDay: string | null; triedToday: boolean; since: Date }> = {}, set = s) =>
    nextDigestAt(set, now, { lastDay: null, triedToday: false, since, ...x })?.toISOString() ?? null;

  it("раз в 3 дня в 10:00; опоздание до 2 часов догоняем, дальше и после неудачи — завтра", () => {
    expect(next(at("2026-12-25", "09:00"))).toBe(at("2026-12-25", "10:00").toISOString());
    expect(next(at("2026-12-25", "11:59"))).toBe(at("2026-12-25", "10:00").toISOString());
    expect(next(at("2026-12-25", "12:00"))).toBe(at("2026-12-26", "10:00").toISOString());
    expect(next(at("2026-12-25", "10:05"), { triedToday: true })).toBe(at("2026-12-26", "10:00").toISOString());
    expect(next(at("2026-12-25", "10:05"), { lastDay: "2026-12-25", triedToday: true })).toBe(at("2026-12-28", "10:00").toISOString());
    expect(next(at("2026-12-28", "10:00"), { lastDay: "2026-12-25" })).toBe(at("2026-12-28", "10:00").toISOString());
    expect(next(at("2026-12-25", "09:00"), {}, { ...s, enabled: false })).toBeNull();
  });

  it("обновили сервер в 10:30 — сегодняшний прошедший час не догоняем", () => {
    expect(next(at("2026-12-25", "10:31"), { since: at("2026-12-25", "10:30") })).toBe(at("2026-12-26", "10:00").toISOString());
  });

  it("числа, подписи, дни выпуска", () => {
    expect([950, 95_400, 999_600, 1_240_000].map(shortNum)).toEqual(["950", "95 тыс", "1 млн", "1,2 млн"]);
    expect(videoTitle({ caption: "#stage1 #dsg\nКлиент — всегда прав #сто", author: "a" })).toBe("Клиент, всегда прав");
    expect(videoTitle({ caption: "#stage1", author: "tuner" })).toBe("tuner");
    expect(digestPeriod("2026-12-21", 3, null)).toBe("19-21.12");
    expect(digestPeriod("2027-01-01", 3, null)).toBe("30.12-01.01");
    expect(digestPeriod("2026-12-21", 3, "2026-12-19")).toBe("20-21.12");
    expect(digestPeriod("2026-12-21", 3, "2026-12-21")).toBe("21.12");
  });

  it("разбор: частичный ответ принимается, чужие номера и одна причина — нет, пустой — ошибка", () => {
    const got = parseDigestReviews({ reviews: [{ video: 1, reasons: ["А — б", "В", "Г", "Д"] }, { video: 9, reasons: ["а", "б"] }, { video: 2, reasons: ["одна"] }] }, 2);
    expect([...got]).toEqual([[1, ["А, б", "В", "Г"]]]);
    expect(() => parseDigestReviews({ reviews: [] }, 2)).toThrow("ИИ не написал причины");
  });

  it("самая длинная сводка влезает в сообщение Telegram", () => {
    const topics = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, name: "Тема ".repeat(8) + i }));
    const text = digestSummary({
      topics,
      videos: Array.from({ length: 30 }, (_, i) => ({ topicId: `t${i % 12}`, source: "instagram", views: 1e6, viewsPerDay: 1e5, caption: "п".repeat(500), author: "а" })),
      scenarios: Array.from({ length: 3 }, () => ({ title: "и".repeat(120) })),
      notes: ["⚠️ TikTok сегодня не собран"],
      aiError: null,
    });
    expect(text.length).toBeLessThan(3500);
    expect(text).toContain("…и ещё 15 в панели");
  });
});

describe("выпуск", () => {
  let t: T;
  let clock: Date;
  let asked: { kind: "review" | "scenarios"; model: string; effort: string; content: any; prompt: string }[];
  let reply: (kind: "review" | "scenarios") => { status: number; body: any };
  let found: { id: string; title: string; views: number }[];
  let cover: () => Response;
  let topicChecks = 0;
  let topicDown = false;

  const topic = (id: string, ru: string): Topic => ({ id, name: `Тема ${id}`, phrases: [], ru, kz: "", en: "", tags: [], enabled: true });
  const message = (json: unknown) => ({ status: 200, body: { id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: JSON.stringify(json) }], stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 1000 } } });
  const reviews = () => ({ reviews: found.map((_, i) => ({ video: i + 1, reasons: ["Спор с первой фразы — цепляет.", "Короткий ролик."] })) });
  const scen = () => ({ scenarios: [1, 2, 3].map((n) => ({ title: `Идея ${asked.length}.${n}`, hook: "Угадай — что сломалось?", shots: ["Сканер крупно"], voiceover: "Проверь себя", duration_sec: 20, platforms: ["tiktok", "instagram"], based_on: [1, 1, 77] })) });
  const work = async () => { while (await runNextDigestJob(t.ctx)); };
  const issue = async (by: number | null = null) => {
    enqueueDigest(t.ctx, by === null ? null : (t.db.prepare("SELECT * FROM people WHERE id = ?").get(by) as any));
    await runNextDigest(t.ctx);
    return digestView(t.ctx).digest!.id;
  };
  const count = (sql: string) => (t.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get() as { n: number }).n;
  const summaries = () => t.telegram.outbox.filter((m) => m.text.includes("Подборка идей ·"));
  const browser = async (id: number) => {
    t.db.prepare("INSERT INTO sessions (person_id, token_hash, created_at, last_seen_at, expires_at, user_agent, ip) VALUES (?, ?, ?, ?, '2099-01-01T00:00:00Z', 'x', '127.0.0.1')")
      .run(id, crypto.createHash("sha256").update(`t${id}`).digest("hex"), clock.toISOString(), clock.toISOString());
    const b = new Browser(await makeApp(t));
    b.cookies.cf_session = `t${id}`;
    return b;
  };

  beforeEach(() => {
    t = makeCtx({ env: { ANTHROPIC_API_KEY: "k", GOOGLE_REFRESH_TOKEN: "g", GOOGLE_CLIENT_ID: "i", GOOGLE_CLIENT_SECRET: "s" } });
    clock = at("2026-12-25", "10:00");
    t.ctx.now = () => clock;
    t.db.prepare("UPDATE schema_migrations SET applied_at = '2026-12-20 00:00:00'").run();
    // Собирает только YouTube: Apify здесь не нужен.
    t.db.prepare("INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('ideas', ?, '', '')")
      .run(JSON.stringify({ ...defaultSettings().ideas, topics: [topic("a", "чип тюнинг"), topic("b", "диагностика")], tiktok: false, instagram: false }));
    t.db.prepare("INSERT INTO people (id, role, display_name, telegram_id) VALUES (1, 'admin', 'Админ', 501), (2, 'operator', 'Оператор', 502)").run();
    asked = [];
    topicChecks = 0;
    topicDown = false;
    found = [{ id: "v1", title: "Клиент сам всё починил", views: 240_000 }, { id: "v2", title: "Ошибка P0420", views: 95_000 }];
    cover = () => new Response(Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]));
    reply = (kind) => message(kind === "review" ? reviews() : scen());
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    t.ctx.fetch = (async (input: any, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host === "api.anthropic.com") {
        const b = JSON.parse(String(init!.body));
        // Проверка темы идёт раньше, во время сбора (test/digests.test.ts); здесь по теме всё, кроме «Чужой…».
        if (b.output_config.format.schema.properties.verdicts) {
          topicChecks++;
          if (topicDown) return json({ type: "error", error: { type: "invalid_request_error", message: "сломалось" } }, 400);
          const c = b.messages[0].content;
          const text: string = typeof c === "string" ? c : c.at(-1).text;
          const verdicts = [...text.matchAll(/^Ролик (\d+)\..*\nПодпись: «(.*)»$/gm)].map((m) => ({ video: Number(m[1]), why: "О своём.", about: m[2]!.startsWith("Чужой") ? "no" : "service" }));
          return json(message({ verdicts }).body);
        }
        const kind = b.output_config.format.schema.properties.reviews ? "review" : "scenarios";
        const content = b.messages[0].content;
        asked.push({ kind, model: b.model, effort: b.output_config.effort, content, prompt: typeof content === "string" ? content : content.at(-1).text });
        const r = reply(kind);
        return json(r.body, r.status);
      }
      if (url.host === "oauth2.googleapis.com") return json({ access_token: "yt" });
      if (url.pathname === "/youtube/v3/search") return json({ items: found.map((v) => ({ id: { videoId: v.id } })) });
      if (url.pathname === "/youtube/v3/videos") {
        return json({ items: found.map((v) => ({ id: v.id, snippet: { title: v.title, channelTitle: "канал", publishedAt: new Date(clock.getTime() - 3 * 86_400_000).toISOString(), thumbnails: { high: { url: `https://i.ytimg.com/vi/${v.id}/hq.jpg` } } }, statistics: { viewCount: String(v.views) }, contentDetails: { duration: "PT45S" } })) });
      }
      if (url.host === "i.ytimg.com") return cover();
      throw new Error(`лишний запрос ${url}`);
    }) as typeof fetch;
  });

  it("проверка темы видна Админу: сколько отсеяно, а при сбое предупреждение", async () => {
    found.push({ id: "v3", title: "Чужой ролик про горы", views: 900_000 });
    await issue();
    await work();
    expect(topicChecks).toBe(2);
    expect(summaries()[0]!.text).toContain("Отсеяно не по теме: 1, список в панели");
    expect(summaries()[0]!.text).not.toContain("Чужой");
    clock = at("2026-12-28", "10:00");
    found = [{ id: "v4", title: "Чужой ролик", views: 900_000 }];
    topicDown = true;
    await issue();
    await work();
    expect(summaries()[1]!.text).toContain("⚠️ Проверка темы не сработала");
    expect(digestView(t.ctx).digest).toMatchObject({ topicError: expect.stringContaining("сломалось"), dropped: [] });
  });

  it("критерий 1: по расписанию собран, разобран, 3 Сценария, сводка — только Админу и один раз", async () => {
    clock = at("2026-12-25", "09:59");
    expect(digestSchedule(t.ctx)).toBeNull();
    clock = at("2026-12-25", "10:00");
    const id = digestSchedule(t.ctx)!;
    expect(digestSchedule(t.ctx)).toBeNull(); // уже в очереди
    await runNextDigest(t.ctx);
    expect(t.telegram.outbox).toEqual([]); // сводка ждёт ИИ
    expect(digestView(t.ctx).digest!.ideas).toMatchObject({ writing: true, scenarios: [] });
    await work();

    expect(asked.map((a) => [a.kind, a.model, a.effort])).toEqual([["review", "claude-fable-5-2", "medium"], ["scenarios", "claude-fable-5-2", "high"]]);
    expect(asked[0]!.content.map((c: any) => c.type)).toEqual(["text", "image", "text", "image", "text"]);
    expect(asked[0]!.content[1].source).toMatchObject({ type: "base64", media_type: "image/jpeg" });
    for (const part of ["Клиент сам всё починил", "просмотры 240000", "расшифровки нет", "длина 45 с"]) expect(asked[0]!.prompt).toContain(part);
    for (const part of ["Почему выстрелил: Спор с первой фразы, цепляет.", "tiktok, instagram", "Напиши 3 Сценария"]) expect(asked[1]!.prompt).toContain(part);

    const d = digestView(t.ctx).digest!;
    expect(d.topics.flatMap((x) => x.videos).map((v) => v.reasons.length)).toEqual([2, 2]);
    expect(d.ideas).toMatchObject({ writing: false, retry: false, lastError: null });
    expect(d.ideas.scenarios).toHaveLength(3);
    expect(d.ideas.scenarios[0]).toMatchObject({ status: "new", hook: "Угадай, что сломалось?", basedOn: [{ source: "youtube", title: "Клиент сам всё починил" }] });
    expect(count("ai_usage WHERE task IN ('ideas', 'scenarios')")).toBe(2); // в потолке расходов

    expect(summaries()).toHaveLength(1);
    const m = summaries()[0]!;
    expect(m.chatId).toBe(501);
    for (const part of ["Подборка идей · 23-25.12", "🔥 Выстрелило (2):", "• YouTube · 240 тыс 👁 (80 тыс/сут): «Клиент сам всё починил»", "Свежих хитов нет: Тема b", "🎬 Идеи для нас:\n1. «Идея 2.1»", `/ideas/digests/${id}`]) expect(m.text).toContain(part);
    expect(m.text).not.toMatch(/[—–]/);
    expect(count("digest_jobs WHERE done_at IS NULL")).toBe(0);
    expect(id).toBe(d.id);

    // Следующий — через 3 дня
    for (const day of ["2026-12-26", "2026-12-27"]) { clock = at(day, "10:00"); expect(digestSchedule(t.ctx)).toBeNull(); }
    clock = at("2026-12-28", "10:00");
    expect(digestSchedule(t.ctx)).toBe(id + 1);
  });

  it("роликов нет — ИИ не зовём, сводка всё равно приходит; «Ещё идеи» не по чему", async () => {
    found = [];
    const id = await issue();
    await work();
    expect(asked).toEqual([]);
    expect(summaries()[0]!.text).toContain("Свежих хитов нет");
    expect((await (await browser(1)).post(`/api/digests/${id}/more`)).status).toBe(400);
  });

  it("не собрано — сводки нет, ИИ не зовём; завтра в тот же час ещё раз", async () => {
    const real = t.ctx.fetch;
    t.ctx.fetch = async () => new Response("{}", { status: 500 });
    digestSchedule(t.ctx);
    await runNextDigest(t.ctx);
    await work();
    expect([count("digest_jobs"), asked.length, summaries().length]).toEqual([0, 0, 0]);
    t.ctx.fetch = real;
    clock = at("2026-12-25", "11:00");
    expect(digestSchedule(t.ctx)).toBeNull();
    clock = at("2026-12-26", "10:00");
    expect(digestSchedule(t.ctx)).not.toBeNull();
  });

  it("ИИ молчит: 3 попытки через полчаса, готовый разбор не оплачивается снова, потом сводка с пометкой", async () => {
    reply = (kind) => (kind === "review" ? message(reviews()) : { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "нет" } } });
    await issue();
    await work();
    expect(asked.map((a) => a.kind)).toEqual(["review", "scenarios"]);
    expect([summaries().length, digestView(t.ctx).digest!.ideas.retry]).toEqual([0, true]);
    for (const time of ["10:31", "11:02"]) { clock = at("2026-12-25", time); await work(); }
    expect(asked.map((a) => a.kind)).toEqual(["review", "scenarios", "scenarios", "scenarios"]);
    expect(summaries()).toHaveLength(1);
    expect(summaries()[0]!.text).toMatch(/⚠️ ИИ не дописал выпуск: [\s\S]*Ещё идеи/);
    clock = at("2026-12-25", "12:00");
    await work();
    expect(asked).toHaveLength(4);
    expect(digestView(t.ctx).digest!.ideas).toMatchObject({ retry: false, writing: false });
  });

  it("не вышел только разбор: на последней попытке Сценарии пишутся и без него; обложки только в первой", async () => {
    reply = (kind) => (kind === "scenarios" ? message(scen()) : { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "нет" } } });
    await issue();
    for (const time of ["10:00", "10:31", "11:02"]) { clock = at("2026-12-25", time); await work(); }
    expect(asked.map((a) => [a.kind, typeof a.content])).toEqual([["review", "object"], ["review", "string"], ["review", "string"], ["scenarios", "string"]]);
    expect(count("scenarios")).toBe(3);
    expect(summaries()).toHaveLength(1);
  });

  it("обложка не открылась или не картинка — разбор идёт без неё", async () => {
    let n = 0;
    cover = () => (n++ ? new Response("<html>") : new Response("", { status: 404 }));
    await issue();
    await work();
    expect(typeof asked[0]!.content).toBe("string");
    expect(count("scenarios")).toBe(3);
  });

  it("перезапуск посреди работы: Сценарии уже есть — второй раз не платим; вечный обрыв ограничен", async () => {
    await issue();
    await work();
    t.db.prepare("UPDATE digest_jobs SET done_at = NULL").run();
    expect(resetStaleDigestJobs(t.ctx)).toBe(1);
    await work();
    expect([asked.length, count("scenarios"), summaries().length]).toEqual([2, 3, 1]);

    t.db.prepare("DELETE FROM scenarios").run();
    t.db.prepare("UPDATE digest_jobs SET done_at = NULL, started_at = NULL, attempts = 3").run();
    await work();
    expect(asked).toHaveLength(2);
    expect(count("digest_jobs WHERE done_at IS NULL")).toBe(0);
  });

  it("критерий 2: «Ещё идеи» — 3 новых без повторов и без сводки; дважды сразу нельзя; Оператору закрыто", async () => {
    const id = await issue();
    await work();
    t.db.prepare("UPDATE scenarios SET status = 'rejected' WHERE title = 'Идея 2.3'").run();
    const admin = await browser(1);
    const operator = await browser(2);
    expect((await operator.post(`/api/digests/${id}/more`)).status).toBe(403);
    expect((await operator.get("/api/digests/last")).status).toBe(403);
    expect((await admin.post("/api/digests/999/more")).status).toBe(404);
    expect((await admin.post(`/api/digests/${id}/more`)).json.digest.ideas).toMatchObject({ writing: true });
    expect((await admin.post(`/api/digests/${id}/more`)).status).toBe(400);
    await work();
    expect(asked.map((a) => a.kind)).toEqual(["review", "scenarios", "scenarios"]);
    expect(asked[2]!.prompt).toMatch(/уже есть Сценарии[\s\S]*Идея 2\.1[\s\S]*Не подходит[\s\S]*Идея 2\.3/);
    const list = (await admin.get("/api/digests/last")).json.digest.ideas.scenarios;
    expect(list).toHaveLength(6);
    expect(summaries()).toHaveLength(1);
    // Статус Сценария меняет только Админ
    expect((await operator.post(`/api/scenarios/${list[0].id}/status`, { status: "work" })).status).toBeGreaterThanOrEqual(400);
    expect((await admin.post(`/api/scenarios/${list[0].id}/status`, { status: "work" })).status).toBe(200);
  });

  it("критерий 2: «Собрать сейчас» — раз в сутки по Астане; расписание не сдвигает, сбор подряд ждёт полчаса", async () => {
    clock = at("2026-12-25", "09:50");
    const admin = await browser(1);
    expect((await admin.get("/api/digests/last")).json).toMatchObject({ manualUsed: false, nextAt: at("2026-12-25", "10:00").toISOString() });
    expect((await admin.post("/api/digests")).status).toBe(200);
    await runNextDigest(t.ctx);
    const second = await admin.post("/api/digests");
    expect([second.status, JSON.stringify(second.json)]).toEqual([400, expect.stringContaining("раз в сутки")]);
    expect((await admin.get("/api/digests/last")).json.manualUsed).toBe(true);
    clock = at("2026-12-25", "10:00");
    expect(digestSchedule(t.ctx)).toBeNull();
    clock = at("2026-12-25", "10:21");
    expect(digestSchedule(t.ctx)).not.toBeNull();
    await runNextDigest(t.ctx);
    clock = at("2026-12-25", "23:59");
    expect((await admin.post("/api/digests")).status).toBe(400);
    clock = at("2026-12-26", "00:00");
    expect((await admin.post("/api/digests")).status).toBe(200);
  });

  it("не собравшийся ручной выпуск попытку не сжигает", async () => {
    const real = t.ctx.fetch;
    t.ctx.fetch = async () => new Response("{}", { status: 500 });
    await issue(1);
    t.ctx.fetch = real;
    expect(digestView(t.ctx)).toMatchObject({ manualUsed: false, digest: { status: "failed" } });
    await issue(1);
    expect(digestView(t.ctx)).toMatchObject({ manualUsed: true, digest: { status: "collected" } });
  });

  it("тикет 42: архив, выпуск по номеру, новый сбор не прячет прошлый; обложка лежит у нас и доступна только Админу", async () => {
    const first = await issue();
    await work();
    clock = at("2026-12-28", "10:00");
    found = [{ id: "v3", title: "Третий", views: 70_000 }];
    const second = await issue(1);
    await work();
    const admin = await browser(1);
    const operator = await browser(2);
    expect((await admin.get("/api/digests")).json.items).toMatchObject([
      { id: second, period: "26-28.12", manual: true, videos: 1, ideas: 3 },
      { id: first, period: "23-25.12", manual: false, videos: 2, ideas: 3 },
    ]);
    expect((await admin.get(`/api/digests/${first}`)).json).toMatchObject({ pending: null, digest: { id: first, period: "23-25.12", manual: false } });
    expect((await admin.get("/api/digests/999")).status).toBe(404);

    t.db.prepare("INSERT INTO digests (status, created_at, finished_at, error) VALUES ('failed', ?, ?, 'сборщики молчат')").run(clock.toISOString(), clock.toISOString());
    expect((await admin.get("/api/digests/last")).json).toMatchObject({ pending: { failed: true, error: "сборщики молчат" }, digest: { id: second } });
    expect((await admin.get("/api/digests")).json.items).toHaveLength(2);

    const v = digestView(t.ctx, first).digest!.topics.flatMap((x) => x.videos)[0]!;
    expect(v.cover).toBe(true);
    const url = `/api/digests/covers/${v.id}`;
    const img = await (await makeApp(t)).inject({ url, cookies: { cf_session: "t1" } });
    expect([img.statusCode, img.headers["content-type"], img.rawPayload[0]]).toEqual([200, "image/jpeg", 0xff]);
    expect((await admin.get("/api/digests/covers/999")).status).toBe(404);
    for (const u of [url, "/api/digests", `/api/digests/${first}`, "/api/scenarios"]) expect((await operator.get(u)).status, u).toBe(403);
  });

  it("«Все идеи»: фильтр по статусу и источнику, откуда идея, счёт и «показать ещё»", async () => {
    const id = await issue();
    await work();
    const now = clock.toISOString();
    t.db.prepare("INSERT INTO notes (id, author_id, text, event_date, remind_days, language, source, created_at, updated_at) VALUES (7, 1, 'Рассрочка', '2026-12-31', 3, 'ru', 'panel', ?, ?)").run(now, now);
    t.db.prepare("INSERT INTO scenarios (source, note_id, title, hook, shots, voiceover, duration_sec, platforms, status, model, created_at, updated_at) VALUES ('note', 7, 'Из заметки', 'х', '[]', '', 20, '[\"tiktok\"]', 'work', 'm', ?, ?)").run(now, now);
    t.db.prepare("INSERT INTO scenarios (source, title, hook, shots, voiceover, duration_sec, platforms, status, model, created_at, updated_at) VALUES ('digest', 'Старая', 'х', '[]', '', 20, '[]', 'done', 'm', '2025-01-01', '')").run();
    const admin = await browser(1);
    const get = async (q: string) => (await admin.get(`/api/scenarios${q}`)).json;
    const all = await get("");
    expect([all.total, all.items.length]).toEqual([5, 5]);
    expect(all.items[0]).toMatchObject({ title: "Из заметки", source: "note", origin: { label: "Заметка: Рассрочка", to: "/ideas/notes/7" } });
    expect(all.items[1].origin).toEqual({ label: "Подборка 23-25.12", to: `/ideas/digests/${id}` });
    expect(all.items[4].origin).toEqual({ label: "Подборка", to: null });
    expect((await get("?source=digest&status=new")).total).toBe(3);
    expect((await get("?source=hit")).total).toBe(0);
    expect((await get("?status=work")).items.map((x: any) => x.title)).toEqual(["Из заметки"]);
    const part = await get("?limit=2");
    expect([part.total, part.items.length]).toEqual([5, 2]);
  });

  it("хранение: через год выпуск, ролики и лишние идеи удаляются, «В работе» и «Снято» остаются со ссылками; круг запросов не сбивается", async () => {
    await issue();
    await work();
    const ids = (t.db.prepare("SELECT id FROM scenarios ORDER BY id").all() as { id: number }[]).map((x) => x.id);
    t.db.prepare("UPDATE scenarios SET status = 'work' WHERE id = ?").run(ids[0]!);
    t.db.prepare("UPDATE scenarios SET status = 'done' WHERE id = ?").run(ids[1]!);
    const covers = () => fs.readdirSync(path.join(t.dir, "ideas-covers")).length;
    expect(covers()).toBe(2);
    clock = at("2027-12-25", "09:00");
    expect(cleanupDigests(t.ctx)).toBe(0);
    found = [{ id: "v9", title: "Новый", views: 50_000 }];
    await issue();
    clock = at("2027-12-25", "10:01");
    expect(cleanupDigests(t.ctx)).toBe(1);
    // Осталась только обложка нового выпуска: она сохраняется при сборе.
    expect(fs.readdirSync(path.join(t.dir, "ideas-covers"))).toEqual((t.db.prepare("SELECT id FROM digest_videos").all() as { id: number }[]).map((v) => String(v.id)));
    const left = t.db.prepare("SELECT digest_id, status, based_on FROM scenarios ORDER BY id").all() as any[];
    expect(left.map((x) => [x.digest_id, x.status, JSON.parse(x.based_on)[0].title])).toEqual([[null, "work", "Клиент сам всё починил"], [null, "done", "Клиент сам всё починил"]]);
    expect([count("digests"), count("digest_videos"), count("digest_jobs")]).toEqual([1, 1, 1]);
    expect((t.db.prepare("SELECT turn FROM digests").get() as any).turn).toBe(1);
  });
});

it("миграция 16: старые выпуски получают номер круга, платных задач им не ставим", () => {
  const db = openDb(":memory:");
  migrate(db, migrations.filter((m) => m.id < 16));
  const put = db.prepare("INSERT INTO digests (status, created_at) VALUES (?, '2026-12-25T05:00:00.000Z')");
  for (const s of ["collected", "failed", "collected"]) put.run(s);
  migrate(db, migrations);
  expect((db.prepare("SELECT turn FROM digests ORDER BY id").all() as any[]).map((x) => x.turn)).toEqual([0, null, 1]);
  expect(db.prepare("SELECT COUNT(*) AS n FROM digest_jobs").get()).toEqual({ n: 0 });
});
