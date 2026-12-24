// Сбор цифр аналитики (тикет 36): снимки раз в сутки, досчёт прошлых дней, «нет» вместо нуля, сбой одной Площадки
// не ломает остальные, повтор не плодит строк и не платит дважды. Все API — заглушка fetch, наружу ничего не уходит.
import { beforeEach, describe, expect, it } from "vitest";
import { defaultSettings, normalizeSection } from "../src/domain/settings.ts";
import { lastFullDay } from "../src/platforms/stats.ts";
import { collectDay, statsTick, statsView } from "../src/services/stats.ts";
import type { Platform } from "../src/domain/types.ts";
import { makeCtx, type T } from "./helpers.ts";

type Reply = { status?: number; body: unknown; headers?: Record<string, string> };
type Handler = (u: URL, init?: RequestInit) => Reply | undefined;

const ENV = { META_PAGE_TOKEN: "page", META_USER_TOKEN: "user", THREADS_TOKEN: "th", GOOGLE_REFRESH_TOKEN: "g", GOOGLE_CLIENT_ID: "i", GOOGLE_CLIENT_SECRET: "s", BUFFER_ACCESS_TOKEN: "b", APIFY_TOKEN: "a", TELEGRAM_BOT_TOKEN: "1:x" };
const ONE: Platform[] = ["youtube", "facebook", "instagram", "threads", "tiktok"];

describe("сбор цифр", () => {
  let t: T;
  let calls: URL[];
  let over: Handler;
  /** До какого дня YouTube уже досчитал. */
  let ytUntil: string;

  const names = (u: URL) => (u.searchParams.get("metric") ?? "").split(",");
  const labels = (from: string, to: string) => {
    const out: string[] = [];
    for (let d = Date.parse(from); d <= Date.parse(to); d += 86_400_000) out.push(new Date(d).toISOString().slice(0, 10));
    return out;
  };
  const reply: Handler = (u, init) => {
    const p = u.pathname;
    if (u.host === "oauth2.googleapis.com") return { body: { access_token: "yt" } };
    if (u.host === "youtubeanalytics.googleapis.com") {
      const cols = u.searchParams.get("metrics")!.split(",");
      if (u.searchParams.get("dimensions") === "video") return { body: { columnHeaders: ["video", ...cols].map((name) => ({ name })), rows: [] } };
      const days = labels(u.searchParams.get("startDate")!, u.searchParams.get("endDate")!).filter((d) => d <= ytUntil);
      return { body: { columnHeaders: ["day", ...cols].map((name) => ({ name })), rows: days.map((d) => [d, 2, 1, 100, 30, 50, -1, 0, 1]) } };
    }
    if (p === "/youtube/v3/channels") return { body: { items: [{ statistics: { subscriberCount: "679" } }] } };
    if (p === "/youtube/v3/videos") return { body: { items: u.searchParams.get("id")!.split(",").map((id) => ({ id, statistics: { viewCount: "85", likeCount: "3", commentCount: "0" } })) } };
    if (u.host === "api.apify.com") return { status: 201, body: [{ authorMeta: { name: "hartmannkz", fans: 5359 } }] };
    if (u.host === "api.buffer.com") {
      const q = JSON.parse(String(init!.body));
      const headers = { ratelimit: '"15m"; r=148; t=8, "24h"; r=598; t=8, "30d"; r=983; t=8' };
      if (q.query.includes("organizations")) return { headers, body: { data: { account: { organizations: [{ id: "org" }] } } } };
      if (q.query.includes("aggregatedPostMetrics")) return { headers, body: { data: { aggregatedPostMetrics: { metrics: [{ type: "postCount", value: 9 }, { type: "views", value: 11975 }, { type: "reach", value: 10432 }] } } } };
      const metrics = [["views", 542], ["reactions", 6], ["comments", 0], ["shares", 0], ["reach", 0], ["averageTimeWatched", 10.32]].map(([type, value]) => ({ type, value }));
      return { headers, body: { data: Object.fromEntries(Object.keys(q.variables).map((k) => [k.replace("i", "p"), { metricsUpdatedAt: "2026-12-21T03:50:00Z", metrics }])) } };
    }
    if (p.endsWith("/threads_insights")) {
      if (names(u)[0] === "followers_count") return { body: { data: [{ name: "followers_count", total_value: { value: 503 } }] } };
      const day = new Date(Number(u.searchParams.get("since")) * 1000).toISOString().slice(0, 10);
      const prev = new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
      return { body: { data: [{ name: "views", period: "day", values: [{ value: 999, end_time: `${prev}T08:00:00+0000` }, { value: 55, end_time: `${day}T08:00:00+0000` }] }] } };
    }
    if (u.host === "graph.threads.net") return { body: { data: [["views", 13], ["likes", 1], ["replies", 0], ["reposts", 1], ["quotes", 1], ["shares", 0]].map(([name, value]) => ({ name, period: "lifetime", values: [{ value }] })) } };
    if (p.endsWith("/insights") && p.includes("PAGE_")) return { body: { data: [
      { name: "post_media_view", period: "lifetime", values: [{ value: 13 }] },
      { name: "post_activity_by_action_type", period: "lifetime", values: [{ value: { like: 1 } }] },
      { name: "post_video_avg_time_watched", period: "day", values: [{ value: 1 }] },
      { name: "post_video_avg_time_watched", period: "lifetime", values: [{ value: 9446 }] },
    ] } };
    if (p.endsWith("/PAGE/insights")) {
      const ends = labels(new Date(Date.parse(u.searchParams.get("since")!) + 86_400_000).toISOString().slice(0, 10), u.searchParams.get("until")!);
      return { body: { data: names(u).map((name) => ({ name, period: "day", values: ends.map((d) => ({ value: Number(d.slice(8)), end_time: `${d}T08:00:00+0000` })) })) } };
    }
    if (p.endsWith("/IG/insights")) {
      if (names(u)[0] === "follows_and_unfollows") return { body: { data: [{ name: "follows_and_unfollows", total_value: { breakdowns: [{ results: [{ dimension_values: ["FOLLOWER"], value: 4 }, { dimension_values: ["NON_FOLLOWER"], value: 2 }] }] } }] } };
      return { body: { data: [["reach", 100], ["views", 200], ["likes", 5], ["comments", 1], ["shares", 1], ["saves", 1]].map(([name, value]) => ({ name, period: "day", total_value: { value } })) } };
    }
    if (p.endsWith("/insights")) return { body: { data: [["views", 2762], ["reach", 2066], ["likes", 23], ["comments", 0], ["shares", 1], ["saved", 1], ["ig_reels_avg_watch_time", 14786]].map(([name, value]) => ({ name, period: "lifetime", values: [{ value }] })) } };
    if (p.endsWith("/PAGE")) return { body: { followers_count: 183 } };
    if (p.endsWith("/IG")) return { body: { followers_count: 8351 } };
    if (p.endsWith("/getChatMemberCount")) return { body: { ok: true, result: 77 } };
    return undefined;
  };

  const connect = (p: Platform, status = "connected") =>
    t.db.prepare("INSERT OR REPLACE INTO platform_connections (platform, status, account, account_id, updated_at) VALUES (?, ?, ?, ?, '')")
      .run(p, status, p === "tiktok" ? "hartmannkz" : p, { facebook: "PAGE", instagram: "IG" }[p as string] ?? p);
  const publish = (p: Platform, ext: string, at: string, status = "published") => {
    const v = t.db.prepare("INSERT INTO videos (author_id, source, status, status_at, title, created_at, updated_at) VALUES (1, 'panel', 'completed', '', 'т', '', '')").run().lastInsertRowid;
    return Number(t.db.prepare("INSERT INTO publications (video_id, platform, status, scheduled_at, external_id, published_at, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?, '', '')").run(v, p, status, ext, at).lastInsertRowid);
  };
  const all = (sql: string) => t.db.prepare(sql).all() as any[];
  const hits = (host: string) => calls.filter((u) => u.host === host).length;

  beforeEach(() => {
    t = makeCtx({ env: ENV });
    calls = [];
    over = () => undefined;
    ytUntil = "2026-12-17";
    t.ctx.fetch = (async (url: any, init?: RequestInit) => {
      const u = new URL(String(url));
      calls.push(u);
      const r = over(u, init) ?? reply(u, init) ?? { status: 404, body: { error: { message: `нет заглушки ${u}` } } };
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers });
    }) as typeof fetch;
    t.db.prepare("INSERT INTO people (id, role, display_name) VALUES (1, 'admin', 'Тест')").run();
    ONE.forEach((p) => connect(p));
    // Часы заглушки: 21.12.2026 14:00 по Астане.
  });

  it("сутки: сбор с 05:00 по Астане; последние полные сутки Площадок — по Лос-Анджелесу", () => {
    expect(collectDay(new Date("2026-12-24T23:59:00Z"))).toBeNull();
    expect(collectDay(new Date("2026-12-25T00:00:00Z"))).toBe("2026-12-25");
    expect(lastFullDay(new Date("2026-12-25T00:00:00Z"))).toBe("2026-12-23");
    expect(lastFullDay(new Date("2026-12-25T09:00:00Z"))).toBe("2026-12-24");
  });

  it("5 Площадок и вышедшие Публикации снимаются; чего нет — NULL, а не ноль", async () => {
    for (const p of ONE) publish(p, `${p}-1`, "2026-12-20T10:00:00Z");
    publish("youtube", "deleted", "2026-12-20T10:00:00Z", "deleted");
    const out = await statsTick(t.ctx);
    expect(out).toHaveLength(5);
    expect(all("SELECT platform, status, error FROM stat_runs WHERE status != 'ok'")).toEqual([]);
    expect(Object.fromEntries(all("SELECT platform, followers FROM stat_followers").map((r) => [r.platform, r.followers]))).toEqual({ youtube: 679, facebook: 183, instagram: 8351, threads: 503, tiktok: 5359 });
    const post = (p: string) => all(`SELECT * FROM stat_posts WHERE platform = '${p}'`);
    expect(post("youtube")).toHaveLength(1);
    expect(post("youtube")[0]).toMatchObject({ views: 85, likes: 3, reach: null, saves: null, shares: null, avg_watch_sec: null });
    expect(post("facebook")[0]).toMatchObject({ views: 13, likes: 1, comments: 0, reach: null, engagement: 1, avg_watch_sec: 9.446 });
    expect(post("instagram")[0]).toMatchObject({ views: 2762, reach: 2066, saves: 1, engagement: 25, avg_watch_sec: 14.786 });
    expect(post("threads")[0]).toMatchObject({ views: 13, shares: 2, reach: null, avg_watch_sec: null });
    expect(post("tiktok")[0]).toMatchObject({ views: 542, reach: null, likes: 6, avg_watch_sec: 10.32 });
    expect(all("SELECT * FROM stat_periods")[0]).toMatchObject({ platform: "tiktok", days: 30, posts: 9, views: 11975, reach: 10432, likes: null });
    // Threads: пришло/ушло не отдаёт; метка чужого дня (999) не попала.
    expect(all("SELECT DISTINCT gained, lost, views, reach FROM stat_days WHERE platform = 'threads'")).toEqual([{ gained: null, lost: null, views: 55, reach: null }]);
    expect(all("SELECT DISTINCT gained, lost FROM stat_days WHERE platform = 'instagram'")).toEqual([{ gained: 4, lost: 2 }]);
  });

  it("Facebook подписывает сутки их концом: цифра с end_time 20-го — это 19-е; неполные сутки не берём", async () => {
    await statsTick(t.ctx);
    const fb = all("SELECT day, views FROM stat_days WHERE platform = 'facebook' ORDER BY day");
    expect(fb.at(-1)).toEqual({ day: "2026-12-20", views: 21 });
    expect(fb).toHaveLength(28);
  });

  it("YouTube отстаёт: дни досчитываются в следующие ночи, пропуск работы тоже закрывается", async () => {
    const last = () => all("SELECT MAX(day) AS d, COUNT(*) AS n FROM stat_days WHERE platform = 'youtube'")[0];
    await statsTick(t.ctx);
    expect(last().d).toBe("2026-12-17");
    ytUntil = "2026-12-28";
    t.advance(10 * 86_400_000);
    await statsTick(t.ctx);
    expect(last().d).toBe("2026-12-28");
    expect(all("SELECT day FROM stat_days WHERE platform = 'youtube' AND day > '2026-12-17'")).toHaveLength(11);
  });

  it("повтор за тот же день: строк не больше, Apify второй раз не вызывается", async () => {
    publish("tiktok", "t1", "2026-12-20T10:00:00Z");
    await statsTick(t.ctx);
    const count = () => ["stat_followers", "stat_days", "stat_posts", "stat_periods", "stat_runs"].map((x) => all(`SELECT COUNT(*) AS n FROM ${x}`)[0].n);
    const before = count();
    expect(await statsTick(t.ctx)).toEqual([]);
    t.db.prepare("DELETE FROM stat_runs").run(); // как будто итог ночи потерян
    await statsTick(t.ctx);
    expect(count()).toEqual(before);
    expect(hits("api.apify.com")).toBe(1);
  });

  it("сбой одного API и отключённая Площадка не мешают остальным; повтор через 30 минут, до 3 раз; подключение не трогаем", async () => {
    connect("threads", "disconnected");
    over = (u) => (u.pathname.includes("/IG") ? { status: 400, body: { error: { code: 190, message: "token expired" } } } : undefined);
    await statsTick(t.ctx);
    const status = () => Object.fromEntries(all("SELECT platform, status, attempts FROM stat_runs").map((r) => [r.platform, `${r.status} ${r.attempts}`]));
    expect(status()).toEqual({ youtube: "ok 1", facebook: "ok 1", tiktok: "ok 1", instagram: "partial 1" });
    expect(all("SELECT status FROM platform_connections WHERE platform = 'instagram'")[0].status).toBe("connected");
    expect(await statsTick(t.ctx)).toEqual([]);
    for (let i = 0; i < 4; i++) {
      t.advance(31 * 60_000);
      await statsTick(t.ctx);
    }
    expect(status().instagram).toBe("partial 3");
    expect(status().youtube).toBe("ok 1");
    over = () => undefined;
    t.advance(86_400_000);
    await statsTick(t.ctx);
    expect(all("SELECT status FROM stat_runs WHERE platform = 'instagram' ORDER BY taken_on DESC")[0].status).toBe("ok");
    const view = statsView(t.ctx);
    expect(view.rows.find((r) => r.platform === "threads")).toMatchObject({ connected: false, followers: null });
  });

  it("Apify не ответил — цифры роликов TikTok всё равно сохранены, подписчики доснимаются при повторе", async () => {
    publish("tiktok", "t1", "2026-12-20T10:00:00Z");
    over = (u) => (u.host === "api.apify.com" ? { status: 201, body: [{ error: "not found" }] } : undefined);
    await statsTick(t.ctx);
    expect(all("SELECT status FROM stat_runs WHERE platform = 'tiktok'")[0].status).toBe("partial");
    expect(all("SELECT views FROM stat_posts")).toEqual([{ views: 542 }]);
    const buffer = hits("api.buffer.com");
    over = () => undefined;
    t.advance(31 * 60_000);
    await statsTick(t.ctx);
    expect(all("SELECT followers FROM stat_followers WHERE platform = 'tiktok'")).toEqual([{ followers: 5359 }]);
    expect(hits("api.buffer.com")).toBe(buffer); // уже снятое не спрашиваем снова
  });

  it("Buffer: заготовка из нулей до первого обновления — «нет данных»; пропавший пост не мешает другим", async () => {
    const fresh = publish("tiktok", "fresh", "2026-12-21T08:00:00Z"); // вышел позже, чем Buffer обновлял цифры
    const ok = publish("tiktok", "ok", "2026-12-20T10:00:00Z");
    const gone = publish("tiktok", "gone", "2026-12-20T10:00:00Z");
    over = (u, init) => {
      if (u.host !== "api.buffer.com") return undefined;
      const { variables = {} } = JSON.parse(String(init!.body));
      const k = Object.keys(variables).find((x) => variables[x] === "gone");
      return k ? { body: { data: null, errors: [{ message: "Post not found", path: [k.replace("i", "p")], extensions: { code: "NOT_FOUND" } }] } } : undefined;
    };
    await statsTick(t.ctx);
    const by = Object.fromEntries(all("SELECT publication_id AS id, views, likes FROM stat_posts").map((r) => [r.id, [r.views, r.likes]]));
    expect(by).toEqual({ [fresh]: [null, null], [ok]: [542, 6] });
    expect(by[gone]).toBeUndefined();
    expect(all("SELECT status FROM stat_runs WHERE platform = 'tiktok'")[0].status).toBe("ok");
  });

  it("Buffer: когда запросов на месяц мало, сбор останавливается и оставляет их публикации", async () => {
    for (let i = 0; i < 60; i++) publish("tiktok", `t${i}`, "2026-12-20T10:00:00Z");
    over = (u, init) => (u.host === "api.buffer.com" ? { ...reply(u, init)!, headers: { ratelimit: '"30d"; r=120; t=8' } } : undefined);
    await statsTick(t.ctx);
    expect(hits("api.buffer.com")).toBe(1);
    expect(all("SELECT error FROM stat_runs WHERE platform = 'tiktok'")[0].error).toMatch(/осталось 120 запросов/);
  });

  it("старые Публикации (старше 30 дней) — раз в неделю", async () => {
    publish("instagram", "old", "2026-11-01T10:00:00Z");
    for (let i = 0; i < 8; i++) {
      await statsTick(t.ctx);
      t.advance(86_400_000);
    }
    expect(all("SELECT taken_on FROM stat_posts ORDER BY taken_on")).toEqual([{ taken_on: "2026-12-21" }, { taken_on: "2026-12-28" }]);
  });

  it("выключатели: сбор целиком и платный снимок TikTok; старая панель без новых полей настройки не ломает", async () => {
    const set = (v: object) => t.db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at, updated_by) VALUES ('report', ?, '', '')").run(JSON.stringify(v));
    set({ collect: false });
    expect(await statsTick(t.ctx)).toEqual([]);
    set({ tiktokFollowers: false });
    await statsTick(t.ctx);
    expect(hits("api.apify.com")).toBe(0);
    expect(all("SELECT status FROM stat_runs WHERE platform = 'tiktok'")[0].status).toBe("ok");
    const { collect: _c, tiktokFollowers: _t, ...old } = defaultSettings().report;
    expect(normalizeSection("report", old)).toMatchObject({ collect: true, tiktokFollowers: true });
  });

  it("Telegram-канал не подключён — его просто нет; подключат — пойдёт число участников", async () => {
    await statsTick(t.ctx);
    expect(all("SELECT * FROM stat_runs WHERE platform = 'telegram'")).toEqual([]);
    connect("telegram");
    await statsTick(t.ctx);
    expect(all("SELECT followers FROM stat_followers WHERE platform = 'telegram'")).toEqual([{ followers: 77 }]);
  });
});
