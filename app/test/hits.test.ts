// Наши хиты (тикет 47): 5 Сценариев на залетевшее Видео один раз, 3 по лучшему Видео недели каждый понедельник,
// пометка «порог не пройден», строка в сводке, закрытый доступ Оператору. ИИ и Telegram — заглушки.
import crypto from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { migrations } from "../src/db/migrations.ts";
import { migrate, openDb } from "../src/db/index.ts";
import type { Platform } from "../src/domain/types.ts";
import { addDays } from "../src/platforms/stats.ts";
import { hitView, listHits, resetStaleHitJobs, runNextHitJob } from "../src/services/hit-scenarios.ts";
import { reportsTick } from "../src/services/reports.ts";
import { Browser, makeApp, makeCtx, type T } from "./helpers.ts";

const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:00`);

describe("Наши хиты", () => {
  let t: T;
  let clock: Date;
  let asked: { model: string; max_tokens: number; prompt: string }[]; // только запросы Сценариев
  let scenarios: () => { status: number; body: any };

  const message = (json: unknown) => ({ status: 200, body: { id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: JSON.stringify(json) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } } });
  const scen = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Идея ${asked.length}.${i + 1}`, hook: "Угадай — что сломалось?", shots: ["Сканер – крупно"], voiceover: "Проверь себя", duration_sec: 20, platforms: ["instagram"] }));
  const connect = (p: Platform) => t.db.prepare("INSERT INTO platform_connections (platform, status, account, account_id, updated_at) VALUES (?, 'connected', ?, ?, '')").run(p, p, p);
  const video = (title: string) => Number(t.db.prepare("INSERT INTO videos (author_id, source, status, status_at, title, comment, transcript, created_at, updated_at) VALUES (2, 'panel', 'completed', '', ?, 'покажи цену', 'Сегодня смотрим сканер', '', '')").run(title).lastInsertRowid);
  /** Публикация с просмотрами на 2-е сутки. */
  const publish = (p: Platform, d: string, views: number, vid = video("Ролик")) => {
    const id = Number(t.db.prepare("INSERT INTO publications (video_id, platform, status, scheduled_at, external_id, published_at, created_at, updated_at) VALUES (?, ?, 'published', '', 'x', ?, '', '')").run(vid, p, at(d, "12:00").toISOString()).lastInsertRowid);
    t.db.prepare("INSERT INTO stat_posts (publication_id, taken_on, platform, external_id, views, taken_at) VALUES (?, ?, ?, 'x', ?, '')").run(id, addDays(d, 2), p, views);
    return { id, vid };
  };
  /** Пять прежних Публикаций по 100 просмотров: медиана есть. */
  const history = (p: Platform) => { for (let i = 1; i <= 5; i++) publish(p, `2026-12-0${i}`, 100); };
  const morning = (d: string, time = "09:30", ps: Platform[] = ["instagram", "youtube"]) => {
    clock = at(d, time);
    for (const p of ps) {
      t.db.prepare("INSERT OR REPLACE INTO stat_runs (platform, taken_on, status, started_at, finished_at) VALUES (?, ?, 'ok', '', ?)").run(p, d, at(d, "05:02").toISOString());
      t.db.prepare("INSERT OR REPLACE INTO stat_followers VALUES (?, ?, 100, '')").run(p, d);
    }
  };
  const work = async () => { while (await runNextHitJob(t.ctx)); };
  const count = (sql: string) => (t.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get() as { n: number }).n;
  const message4 = (re: RegExp) => t.telegram.outbox.filter((m) => re.test(m.text)).at(-1)!.text;
  const browser = async (app: Awaited<ReturnType<typeof makeApp>>, id: number) => {
    t.db.prepare("INSERT INTO sessions (person_id, token_hash, created_at, last_seen_at, expires_at, user_agent, ip) VALUES (?, ?, ?, ?, '2099-01-01T00:00:00Z', 'x', '127.0.0.1')")
      .run(id, crypto.createHash("sha256").update(`t${id}`).digest("hex"), clock.toISOString(), clock.toISOString());
    const b = new Browser(app);
    b.cookies.cf_session = `t${id}`;
    return b;
  };

  beforeEach(() => {
    t = makeCtx({ env: { ANTHROPIC_API_KEY: "k" } });
    clock = at("2026-12-25", "09:00");
    t.ctx.now = () => clock;
    asked = [];
    scenarios = () => message({ scenarios: scen(5) });
    t.ctx.fetch = (async (url: any, init?: RequestInit) => {
      expect(String(url)).toContain("api.anthropic.com");
      const b = JSON.parse(String(init!.body));
      const mine = !!b.output_config.format.schema.properties.scenarios;
      if (mine) asked.push({ model: b.model, max_tokens: b.max_tokens, prompt: b.messages[0].content });
      const r = mine ? scenarios() : message({ reasons: ["Вопрос в первой фразе.", "Короткий ролик."], advice: "Начни с вопроса." });
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    t.db.prepare("INSERT INTO people (id, role, display_name, telegram_id) VALUES (1, 'admin', 'Админ', 501), (2, 'operator', 'Оператор', 502)").run();
    connect("instagram"); connect("youtube");
    history("instagram"); history("youtube");
  });

  it("1. залетело в дневном Отчёте: 5 Сценариев с причинами и цифрами, строка со ссылкой под «Залетело»", async () => {
    const { vid } = publish("instagram", "2026-12-23", 310, video("Угадай ошибку"));
    t.db.prepare("INSERT INTO video_texts (video_id, platform, language, title, body, updated_at) VALUES (?, 'instagram', 'ru', '', 'Сможешь угадать?', '')").run(vid);
    morning("2026-12-25");
    await reportsTick(t.ctx);
    const text = t.telegram.outbox[0]!.text;
    expect(text).toMatch(new RegExp(`🚀 Залетело: «Угадай ошибку»\\n.*×3,1 к обычному\\n🎬 5 сценариев по нему \\(ИИ допишет за несколько минут\\): https://content\\.test/ideas/hits/${vid}\\nПочему:`));
    expect(t.telegram.outbox.map((m) => m.chatId)).toEqual([501]);
    expect(listHits(t.ctx).items).toMatchObject([{ videoId: vid, viral: { platformName: "Instagram", ratio: 3.1 }, weeks: [], scenarios: 0, writing: true }]);

    await work();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.model).toBe("claude-fable-5-2");
    for (const part of ["Угадай ошибку", "Сегодня смотрим сканер", "покажи цену", "Сможешь угадать?", "Instagram, ×3,1 к обычному: просмотры 310", "Вопрос в первой фразе.", "Начни с вопроса.", "Напиши 5 Сценариев"]) expect(asked[0]!.prompt).toContain(part);
    const h = hitView(t.ctx, vid);
    expect(h).toMatchObject({ writing: false, scenarios: 5, posts: [{ platformName: "Instagram", ratio: 3.1, viral: true, review: { advice: "Начни с вопроса." } }] });
    expect(h.groups).toHaveLength(1);
    expect(h.groups[0]!.scenarioList).toHaveLength(5);
    expect(h.groups[0]!.scenarioList[0]).toMatchObject({ status: "new", hook: "Угадай, что сломалось?", platformNames: ["Instagram"] });
    expect(JSON.stringify(h.groups[0]!.scenarioList)).not.toMatch(/[—–]/);
  });

  it("2. то же Видео в следующих Отчётах, на другой Площадке и при досчёте Сценарии повторно не пишет", async () => {
    const { vid } = publish("instagram", "2026-12-23", 310);
    publish("youtube", "2026-12-24", 900, vid);
    morning("2026-12-25");
    await reportsTick(t.ctx);
    await work();
    morning("2026-12-26");
    expect((await reportsTick(t.ctx)).join()).toMatch(/вышел Отчёт за 24\.12[\s\S]*пересчитан/);
    await work();
    expect(asked).toHaveLength(1);
    expect([count("hits"), count("hit_jobs"), count("scenarios")]).toEqual([1, 1, 5]);
    expect(message4(/за 24\.12/)).toContain(`🎬 5 сценариев по нему: https://content.test/ideas/hits/${vid}`);
    // Площадка, где Видео залетело позже, видна с причинами
    expect(hitView(t.ctx, vid).posts.map((p) => p.platform).sort()).toEqual(["instagram", "youtube"]);
  });

  it("два залетевших Видео в одном Отчёте: по 5 на каждое, вторая строка ведёт на вкладку", async () => {
    publish("instagram", "2026-12-23", 500); publish("youtube", "2026-12-23", 300);
    morning("2026-12-25");
    await reportsTick(t.ctx);
    await work();
    expect([count("hits"), count("scenarios")]).toEqual([2, 10]);
    expect(t.telegram.outbox[0]!.text).toContain("🎬 По остальным залетевшим сценарии тоже есть: https://content.test/ideas/hits\n");
    expect(asked[1]!.prompt).not.toContain("уже есть Сценарии"); // у другого Видео свои
  });

  it("3. каждый понедельник 3 по лучшему Видео недели; пометка только когда порог не пройден", async () => {
    // Неделя 21-27.12: Видео залетело, 5 Сценариев уже есть, 3 пишутся всё равно
    const hit = publish("instagram", "2026-12-23", 310);
    morning("2026-12-25");
    await reportsTick(t.ctx);
    await work();
    morning("2026-12-28");
    scenarios = () => message({ scenarios: scen(3) });
    await reportsTick(t.ctx);
    expect(message4(/за неделю 21\.12/)).toMatch(/🎬 5 сценариев по нему: \S+\n🎬 3 сценария по лучшему Видео недели \(ИИ допишет/);
    await work();
    expect(asked[1]!.prompt).toMatch(/Напиши 3 Сценария[\s\S]*уже есть Сценарии[\s\S]*Идея 1\.5/);
    let h = hitView(t.ctx, hit.vid);
    expect(h.groups.map((g) => [g.kind, g.scenarioList.length])).toEqual([["weekly", 3], ["viral", 5]]);
    expect(h.weeks).toEqual([{ label: "21–27 декабря", below: null }]);

    // Досчёт в ту же неделю: новых нет, даже если лучшим стало другое Видео
    publish("youtube", "2026-12-27", 180);
    morning("2026-12-29");
    await reportsTick(t.ctx);
    await work();
    expect(count("hits WHERE kind = 'weekly'")).toBe(1);

    // Следующая неделя: порог не пройден
    const best = publish("instagram", "2026-12-30", 150);
    morning("2027-01-04");
    await reportsTick(t.ctx);
    await work();
    expect(count("hits WHERE kind = 'weekly'")).toBe(2);
    const text = message4(/за неделю 28\.12/);
    expect(text).toMatch(/Порог «Залетело» \(×2\) не пройден\.\n🎬 3 сценария по лучшему Видео недели/);
    h = hitView(t.ctx, best.vid);
    expect(h).toMatchObject({ viral: null, scenarios: 3, weeks: [{ below: "порог не пройден (×2 к обычному)" }] });
    expect(asked.at(-1)!.prompt).toContain("не залетело");
  });

  it("прежних Публикаций мало: пометка говорит, что судить рано; неделя без Публикаций — без Сценариев", async () => {
    t.db.prepare("DELETE FROM stat_posts WHERE publication_id > 2").run();
    const { vid } = publish("instagram", "2026-12-23", 310);
    morning("2026-12-28");
    await reportsTick(t.ctx);
    expect(listHits(t.ctx).items[0]).toMatchObject({ videoId: vid, viral: null, weeks: [{ below: "порог не пройден: судить рано, для сравнения есть 2 из 5 прежних Публикаций" }] });
    morning("2027-01-04");
    await reportsTick(t.ctx);
    expect(message4(/за неделю 28\.12/)).not.toContain("🎬");
    expect(count("hits")).toBe(1);
  });

  it("просмотры опоздали: Видео залетело при досчёте — Сценарии пишутся, второго сообщения нет", async () => {
    const { id, vid } = publish("instagram", "2026-12-23", 310);
    t.db.prepare("DELETE FROM stat_posts WHERE publication_id = ?").run(id);
    morning("2026-12-25");
    await reportsTick(t.ctx);
    expect(count("hits")).toBe(0);
    t.db.prepare("INSERT INTO stat_posts (publication_id, taken_on, platform, external_id, views, taken_at) VALUES (?, '2026-12-26', 'instagram', 'x', 400, '')").run(id);
    morning("2026-12-26", "05:10");
    await reportsTick(t.ctx);
    expect(listHits(t.ctx).items).toMatchObject([{ videoId: vid, viral: { ratio: 4 } }]);
    expect(t.telegram.outbox).toHaveLength(1);
  });

  it("4. Оператору и без входа «Наши хиты» закрыты: список, карточка, «Ещё сценарии», статус", async () => {
    const { vid } = publish("instagram", "2026-12-23", 310); // автор Видео — сам Оператор
    morning("2026-12-25");
    await reportsTick(t.ctx);
    await work();
    const app = await makeApp(t);
    const [admin, operator, stranger] = [await browser(app, 1), await browser(app, 2), new Browser(app)];
    const { hitId, scenarioList } = hitView(t.ctx, vid).groups[0]!;
    const status = `/api/scenarios/${scenarioList[0]!.id}/status`;
    for (const url of ["/api/hits", `/api/hits/${vid}`]) {
      expect([(await stranger.get(url)).status, (await operator.get(url)).status, (await admin.get(url)).status]).toEqual([401, 403, 200]);
    }
    expect([(await stranger.post(`/api/hits/${vid}/more`, { hitId })).status, (await operator.post(`/api/hits/${vid}/more`, { hitId })).status]).toEqual([401, 403]);
    expect((await operator.post(status, { status: "work" })).status).toBe(404);
    expect(count("hit_jobs WHERE done_at IS NULL")).toBe(0);

    // Админ: статусы и «Ещё сценарии» как у Заметок
    expect((await admin.post(status, { status: "rejected" })).status).toBe(200);
    expect((await admin.post(`/api/hits/${vid}/more`, { hitId })).json.groups[0]).toMatchObject({ writing: true, want: 3 });
    expect((await admin.post(`/api/hits/${vid}/more`, { hitId })).status).toBe(400); // уже пишутся
    expect((await admin.post(`/api/hits/${vid}/more`, { hitId: 999 })).status).toBe(404);
    expect((await admin.get("/api/hits/999")).status).toBe(404);
    scenarios = () => message({ scenarios: scen(3) });
    await work();
    expect(asked[1]!.prompt).toMatch(/Не подходит[\s\S]*Идея 1\.1/);
    expect((await admin.get(`/api/hits/${vid}`)).json).toMatchObject({ scenarios: 7, writing: false });
    await app.close();
  });

  it("ИИ не ответил: повтор через полчаса, не больше 3 раз; дальше кнопкой, снова 5", async () => {
    const { vid } = publish("instagram", "2026-12-23", 310);
    morning("2026-12-25");
    await reportsTick(t.ctx);
    const good = scenarios;
    scenarios = () => ({ status: 401, body: { type: "error", error: { type: "authentication_error", message: "bad key" } } });
    await work();
    expect(asked).toHaveLength(1);
    expect(hitView(t.ctx, vid).groups[0]).toMatchObject({ writing: false, retry: true, lastError: expect.stringContaining("не принял ключ") });
    clock = new Date(clock.getTime() + 31 * 60_000);
    await work();
    clock = new Date(clock.getTime() + 31 * 60_000);
    await work();
    clock = new Date(clock.getTime() + 24 * 3600_000);
    await work();
    expect(asked).toHaveLength(3);
    expect(hitView(t.ctx, vid).groups[0]).toMatchObject({ writing: false, retry: false, scenarioList: [] });
    scenarios = good;
    const app = await makeApp(t);
    const admin = await browser(app, 1);
    const { hitId } = hitView(t.ctx, vid).groups[0]!;
    expect((await admin.post(`/api/hits/${vid}/more`, { hitId })).json.groups[0].want).toBe(5);
    await work();
    expect(hitView(t.ctx, vid).groups[0]).toMatchObject({ lastError: null, scenarioList: { length: 5 } });
    await app.close();
  });

  it("служба перезапустилась посреди запроса: задача возвращается в очередь", async () => {
    publish("instagram", "2026-12-23", 310);
    morning("2026-12-25");
    await reportsTick(t.ctx);
    t.db.prepare("UPDATE hit_jobs SET started_at = 'x', attempts = 1").run();
    expect(await runNextHitJob(t.ctx)).toBe(false);
    expect(resetStaleHitJobs(t.ctx)).toBe(1);
    await work();
    expect(count("scenarios")).toBe(5);
  });

  it("обновление базы: Сценарии Заметок на месте", () => {
    const db = openDb(":memory:");
    migrate(db, migrations.filter((m) => m.id < 14));
    db.exec("INSERT INTO people (id, role, display_name) VALUES (1, 'admin', 'А'); INSERT INTO notes (id, author_id, text, event_date, source, created_at, updated_at) VALUES (1, 1, 'т', '2026-12-30', 'panel', '', ''); INSERT INTO scenarios (source, note_id, title, hook, model, created_at, updated_at) VALUES ('note', 1, 'т', 'х', 'm', '', '')");
    migrate(db);
    expect(db.prepare("SELECT source, note_id, hit_id FROM scenarios").all()).toEqual([{ source: "note", note_id: 1, hit_id: null }]);
  });
});
