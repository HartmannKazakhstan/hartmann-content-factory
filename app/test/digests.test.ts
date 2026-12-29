// Подборка идей: сбор и отбор (тикет 40) — по критериям приёмки. Apify, YouTube, CDN и OpenAI — заглушки.
import fs from "node:fs";
import os from "node:os";
import { beforeEach, describe, expect, it } from "vitest";
import { BROAD_TAGS, aboutAuto, digestCost, digestNotes, pickQueries, queriesFor, selectVideos, viewsPerDay, type FoundVideo, type SourceReport } from "../src/domain/digest.ts";
import { parseTopicVerdicts } from "../src/domain/digest-topic.ts";
import { SCRAPERS, defaultSettings, type IdeasSettings, type Topic } from "../src/domain/settings.ts";
import { SCRAPER_FORMATS, isoSeconds } from "../src/platforms/scrapers.ts";
import { removeLeftovers, safeUrl, vttText } from "../src/services/digest-text.ts";
import { digestView, enqueueDigest, resetStaleDigests, runNextDigest } from "../src/services/digests.ts";
import { ADMIN_TG, Browser, installAdmin, makeApp, makeCtx, type T } from "./helpers.ts";

const NOW = new Date("2026-12-21T09:00:00Z"); // часы makeCtx
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const topic = (id: string, ru: string, tags: string[] = [], kz = "", en = ""): Topic => ({ id, name: `Тема ${id}`, phrases: [], ru, kz, en, tags, enabled: true });

// ---------- правила

const topicsTags = () => defaultSettings().ideas.topics.flatMap((t) => t.tags);

describe("запросы на выпуск", () => {
  const topics = defaultSettings().ideas.topics;
  const on = topics.filter((t) => t.enabled);
  const texts = (limit: number, turn: number) => pickQueries(topics, limit, turn).map((q) => q.text);

  it("8 направлений пользователя: в каждом выпуске есть каждое, фразы первыми, весь список — по очереди без пропусков", () => {
    expect(on).toHaveLength(8);
    for (const limit of [20, 10]) {
      for (let turn = 0; turn < 40; turn++) {
        const got = pickQueries(topics, limit, turn);
        expect(got).toHaveLength(limit);
        expect(new Set(got.map((q) => q.text)).size).toBe(limit);
        expect(new Set(got.map((q) => q.topicId)).size).toBe(8);
      }
    }
    const all = pickQueries(topics, 200, 5);
    expect(all).toHaveLength(78);
    expect(new Set([0, 1, 2, 3, 4].flatMap((t) => texts(20, t))).size).toBeGreaterThan(70);
    expect(new Set([0, 1, 2, 3, 4].flatMap((t) => texts(20, t)).concat(texts(20, 5))).size).toBe(78);
    expect(new Set(Array.from({ length: 10 }, (_, t) => texts(10, t)).flat()).size).toBe(78);
    const phrases = on.flatMap((t) => t.phrases);
    expect(phrases).toHaveLength(6);
    expect([...texts(20, 0), ...texts(20, 1)]).toEqual(expect.arrayContaining(phrases));
    expect([0, 1, 2].flatMap((t) => texts(10, t))).toEqual(expect.arrayContaining(phrases));
  });

  it("Instagram, 5 запросов: Темы по очереди, все направления за 2 выпуска, весь список — без пропусков", () => {
    const { queriesInstagram } = defaultSettings().ideas;
    for (let t = 0; t < 40; t++) expect(new Set([t, t + 1].flatMap((n) => pickQueries(topics, queriesInstagram, n).map((q) => q.topicId))).size).toBe(8);
    const turns = (want: string[]) => { const got = new Set<string>(); for (let t = 0; t < 99; t++) { texts(queriesInstagram, t).forEach((x) => got.add(x)); if (want.every((x) => got.has(x))) return t + 1; } };
    expect([turns(on.flatMap((t) => t.phrases)), turns(on.flatMap((t) => [...t.phrases, ...t.tags]))]).toEqual([5, 20]);
  });

  it("порядок в Теме: фразы, затем слова и хештеги вперемежку", () => {
    const t = { ...topic("a", "ру", ["#1", "#2"], "кз"), phrases: ["фраза 1", "фраза 2"] };
    expect(pickQueries([t], 30, 0).map((q) => q.text)).toEqual(["фраза 1", "фраза 2", "ру", "#1", "кз", "#2"]);
    expect(pickQueries([t], 4, 1).map((q) => q.text)).toEqual(["кз", "#2", "фраза 1", "фраза 2"]);
  });

  it("выключенная Тема и повтор слова не спрашиваются; хештеги можно отключить; лимит меньше числа Тем не ломает", () => {
    const list = [topic("a", "слово", ["#тег"]), topic("b", "Слово", ["#тег2"]), { ...topic("c", "выкл"), enabled: false }];
    expect(pickQueries(list, 30, 0).map((q) => q.text)).toEqual(["слово", "#тег2", "#тег"]);
    expect(pickQueries(list, 30, 0, false).map((q) => q.text)).toEqual(["слово"]);
    expect(new Set([0, 1, 2, 3, 4, 5, 6, 7].flatMap((t) => pickQueries(topics, 1, t).map((q) => q.topicId))).size).toBe(8);
    expect(pickQueries([], 10, 0)).toEqual([]);
  });

  it("YouTube — та же очередь, 15 поисков: весь список за 7 выпусков, шесть выпусков в сутки укладываются в бесплатные 100", () => {
    const { queriesYoutube } = defaultSettings().ideas;
    expect(queriesYoutube).toBe(15);
    expect(new Set([0, 1, 2, 3, 4, 5, 6].flatMap((t) => texts(queriesYoutube, t))).size).toBe(78);
    expect(queriesYoutube * 6).toBeLessThanOrEqual(100);
  });
});

describe("отбор", () => {
  const s = defaultSettings().ideas;
  const video = (id: string, o: Partial<FoundVideo> = {}, topicId = "a"): FoundVideo => ({
    source: "tiktok", externalId: id, url: `https://t.test/${id}`, caption: id, hashtags: [], author: "x", views: 50_000, likes: null, comments: null, shares: null,
    durationSec: 30, publishedAt: ago(2), coverUrl: null, subtitles: [], mediaUrl: null, query: { text: "q", tag: false, topicId }, ...o,
  });
  const ids = (list: FoundVideo[], shown = new Set<string>(), rules: Partial<IdeasSettings> = {}) => selectVideos(list, { ...s, ...rules }, shown, NOW).map((v) => v.externalId);

  it("границы: до 7 дней, от 10 000 просмотров, до 3 минут; фото и ролики без даты отсеиваются", () => {
    expect(ids([
      video("ok", { views: 10_000, publishedAt: ago(7), durationSec: 180 }),
      video("старый", { publishedAt: ago(7.01) }), video("мало", { views: 9_999 }), video("длинный", { durationSec: 181 }),
      video("фото", { views: null, durationSec: null }), video("фото0", { durationSec: 0 }), video("без даты", { publishedAt: null }),
    ])).toEqual(["ok"]);
  });

  it("по просмотрам в сутки, а не всего; первые сутки не завышаются", () => {
    expect(ids([video("6 дней", { views: 120_000, publishedAt: ago(6) }), video("1 день", { views: 40_000, publishedAt: ago(1) })])).toEqual(["1 день", "6 дней"]);
    expect(viewsPerDay(12_000, ago(0.1), NOW)).toBe(12_000);
    expect(viewsPerDay(90_000, ago(3), NOW)).toBe(30_000);
  });

  it("общий хештег: ролик проходит, только если видно, что он про авто или сервис; остальные запросы не проверяются", () => {
    const by = (text: string, caption: string, hashtags: string[] = []) => aboutAuto({ query: { text, tag: text.startsWith("#"), topicId: "a" }, caption, hashtags });
    for (const c of ["Клиент приехал в автосервис", "авторемонт в Алматы", "POV: your mechanic calls", "my car is dead", "в нашем СТО опять", "көлік жөндеу", "сканер Autel врёт", "диагностика ЭБУ"]) expect(by("#pov", c), c).toBe(true);
    for (const c of ["#pov танцы в офисе", "автор песни", "автограф звезды", "сто раз повторял", "carpet cleaning", "scary story", "Алматы, горы"]) expect(by("#pov", c), c).toBe(false);
    expect(by("#алматы", "вечер", ["#стоалматы"])).toBe(true);
    expect(by("#алматы", "вечер", ["#сто"])).toBe(true);
    expect(by("#stage1", "без слов")).toBe(true);
    expect(by("types of mechanics", "без слов")).toBe(true);
    const own = new Set(topicsTags());
    for (const t of ["#pov", "#скетч", "#клиенты", "#алматы", "#казахстан"]) expect(own.has(t) && BROAD_TAGS.has(t), t).toBe(true);
    // Сам общий хештег в подписи пропуском не служит.
    for (const t of BROAD_TAGS) expect(by(t, t, [t]), t).toBe(false);
    const v = video("чужой", { query: { text: "#pov", tag: true, topicId: "a" } });
    expect(ids([v])).toEqual([]);
    expect(ids([v], new Set(), { autoOnly: false })).toEqual(["чужой"]);
  });

  it("топ-3 на Тему, всего до 10, лучший ролик каждой Темы проходит", () => {
    const list = ["a", "b", "c", "d", "e"].flatMap((t, i) => [1, 2, 3, 4].map((n) => video(`${t}${n}`, { views: 1_000_000 / 10 ** i / n + 10_000 }, t)));
    const got = ids(list);
    expect(got).toHaveLength(10);
    expect(got).toEqual(expect.arrayContaining(["a1", "b1", "c1", "d1", "e1"]));
    expect(got.filter((x) => x.startsWith("a"))).toHaveLength(3);
    expect(ids(list, new Set(), { perTopic: 1, maxPerDigest: 2 })).toEqual(["a1", "b1"]);
  });

  it("без повторов: показанный раньше и найденный двумя запросами", () => {
    expect(ids([video("был"), video("новый"), video("новый", {}, "b")], new Set(["tiktok:был"]))).toEqual(["новый"]);
  });

  it("места делятся между Площадками поровну; кончились ролики у одной — её места берут другие", () => {
    const from = (source: FoundVideo["source"], n: number, views: number) =>
      Array.from({ length: n }, (_, i) => video(`${source}${i}`, { source, views: views - i }, `т${i}`));
    const share = (list: FoundVideo[]) => {
      const got = selectVideos(list, s, new Set(), NOW);
      expect(got.map((v) => v.viewsPerDay)).toEqual(got.map((v) => v.viewsPerDay).sort((a, b) => b - a));
      return (["tiktok", "instagram", "youtube"] as const).map((x) => got.filter((v) => v.source === x).length);
    };
    // YouTube громче всех в тысячу раз — всё равно не больше своей доли.
    expect(share([...from("tiktok", 12, 20_000), ...from("instagram", 12, 30_000), ...from("youtube", 12, 30_000_000)])).toEqual([3, 3, 4]);
    expect(share([...from("tiktok", 12, 20_000), ...from("instagram", 1, 30_000), ...from("youtube", 12, 30_000_000)])).toEqual([4, 1, 5]);
    expect(share([...from("youtube", 12, 30_000_000)])).toEqual([0, 0, 10]);
    expect(share([...from("tiktok", 12, 20_000), ...from("youtube", 2, 30_000_000)])).toEqual([8, 0, 2]);
  });
});

describe("мелочи", () => {
  it("пометки выпуска", () => {
    const r = (source: SourceReport["source"], status: SourceReport["status"]): SourceReport => ({ source, status, queries: 1, received: 0, hits: 0, usd: null, error: null });
    expect(digestNotes([r("tiktok", "ok"), r("instagram", "ok")])).toEqual([]);
    expect(digestNotes([r("tiktok", "failed"), r("instagram", "partial"), r("youtube", "off")])).toEqual([
      "⚠️ TikTok сегодня не собран", "⚠️ Instagram собран не полностью", "⚠️ YouTube выключен в Настройках",
    ]);
    expect(digestNotes([r("tiktok", "failed"), r("instagram", "ok")])).toEqual(["⚠️ TikTok сегодня не собран"]);
  });

  it("10 выпусков по умолчанию укладываются в бесплатные $5, даже по пределам; Starter — по запросу на запуск", () => {
    const s = defaultSettings().ideas;
    const c = digestCost(s);
    expect(c.usd).toBeCloseTo(0.26, 2);
    expect(c.maxUsd).toBeCloseTo(0.28, 2);
    expect(c.maxUsd * 10 + 0.09).toBeLessThan(5);
    const paid = digestCost({ ...s, actorTiktok: "apidojo/tiktok-scraper", actorInstagram: "apidojo/instagram-scraper", queriesTiktok: 30, queriesInstagram: 30 });
    expect(paid.usd).toBeCloseTo(0.24, 2);
  });

  it("у каждого сборщика из Настроек есть формат", () => {
    expect(Object.keys(SCRAPER_FORMATS).sort()).toEqual([...Object.keys(SCRAPERS.tiktok), ...Object.keys(SCRAPERS.instagram)].sort());
  });

  it("субтитры → текст; ссылки внутрь сервера не открываются; длительность YouTube", () => {
    expect(vttText("WEBVTT\r\n\r\n1\r\n00:00:00.000 --> 00:00:01.000\r\n<b>Привет</b> &amp; салем\r\n\r\n00:00:01.000 --> 00:00:02.000\r\nПока\n\n00:00:02.000 --> 00:00:03.000\nПока")).toBe("Привет & салем Пока");
    for (const bad of ["http://cdn.test/a", "https://127.0.0.1/a", "https://[::1]/a", "https://localhost/a", "https://redis.internal/a", "https://cdn.test:8443/a", "file:///etc/passwd", "нет"]) expect(safeUrl(bad)).toBeNull();
    expect(safeUrl("https://v16.tiktokcdn.com/a?b=1")).not.toBeNull();
    expect(isoSeconds("PT2M5S")).toBe(125);
    expect(isoSeconds("P0D")).toBe(0);
    expect(isoSeconds("?")).toBeNull();
  });
});

// ---------- сбор целиком

type Net = {
  tiktok: (keywords: string[]) => unknown[];
  instagram: (keywords: string[]) => unknown[];
  /** Ответ на запуск актора вместо обычного. */
  start?: (actor: string) => { status: number; body: unknown } | "сеть" | undefined;
  runStatus: string;
  message: string;
  youtube: { id: string; views: number }[];
  /** Ответ Claude на проверку темы: null — сбой. */
  topic?: (prompt: string, images: number) => { about: string; why: string }[] | null;
  /** Субтитры TikTok и подпись-речь по ссылке. */
  vtt: Record<string, string>;
  /** Поля сумм в ответе о запуске — сырым JSON, как их пишет Apify. */
  sums: string;
};

const ttRow = (keyword: string, id: string, o: Record<string, unknown> = {}) => ({
  id, keyword, title: `ролик ${id}`, views: 90_000, likes: 5, comments: 1, shares: 2, hashtags: ["stage1"], channel: { username: "tuner" },
  uploadedAtFormatted: ago(3), video: { duration: 40, cover: "https://p16.tiktokcdn.com/c.jpg" }, postPage: `https://www.tiktok.com/@tuner/video/${id}`,
  subtitleInformation: [{ caption_format: "webvtt", language_code: "eng", url: "https://v16.tiktokcdn.com/en.vtt" }, { caption_format: "webvtt", language_code: "rus", url: "https://v16.tiktokcdn.com/ru.vtt" }], ...o,
});
const igRow = (keyword: string, shortcode: string, o: Record<string, unknown> = {}) => ({
  recordType: "post", keyword, shortcode, url: `https://www.instagram.com/reel/${shortcode}/`, type: "reel", caption: `рилс ${shortcode}`, hashtags: [], takenAt: ago(1),
  likeCount: null, commentCount: 3, playCount: 70_000, videoDuration: 20.5, displayUrl: "https://scontent.cdninstagram.com/c.jpg", videoUrl: "https://scontent.cdninstagram.com/v.mp4", ownerUsername: "garage", ...o,
});

function setup(topics: Topic[], over: Partial<IdeasSettings> = {}, env: Record<string, string> = {}) {
  const t = makeCtx({ env: { ...env, APIFY_TOKEN: "секрет", OPENAI_API_KEY: "o", GOOGLE_REFRESH_TOKEN: "g", GOOGLE_CLIENT_ID: "i", GOOGLE_CLIENT_SECRET: "s" } });
  t.db.prepare("INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('ideas', ?, '', '')").run(JSON.stringify({ ...defaultSettings().ideas, topics, ...over }));
  const net: Net = { tiktok: () => [], instagram: () => [], runStatus: "SUCCEEDED", message: "", youtube: [], vtt: {}, sums: '"usageTotalUsd":0.03' };
  const calls: { url: URL; body: any }[] = [];
  const runs: { actor: string; input: any; query: URLSearchParams; rows: unknown[] }[] = [];
  /** Временные папки со звуком, которые есть на диске прямо во время расшифровки и после неё. */
  const temp = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("cf-ideas-"));
  t.ctx.fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = typeof init?.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : init?.body;
    calls.push({ url, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.host === "api.apify.com") {
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer секрет");
      const act = /\/acts\/([^/]+)\/runs$/.exec(url.pathname);
      if (act) {
        const actor = act[1]!.replace("~", "/");
        const custom = net.start?.(actor);
        if (custom === "сеть") throw new TypeError("fetch failed");
        if (custom) return json(custom.body, custom.status);
        const words = body.keywords ?? body.hashtags ?? body.startUrls;
        runs.push({ actor, input: body, query: url.searchParams, rows: actor.includes("tiktok") ? net.tiktok(words) : net.instagram(words) });
        return new Response(`{"data":{"id":"r${runs.length}","status":"RUNNING","defaultDatasetId":"d${runs.length}",${net.sums}}}`, { status: 201 });
      }
      const run = /\/actor-runs\/r(\d+)$/.exec(url.pathname);
      if (run) return new Response(`{"data":{"id":"r${run[1]}","status":"${net.runStatus}","statusMessage":"${net.message}","defaultDatasetId":"d${run[1]}",${net.sums}}}`);
      const ds = /\/datasets\/d(\d+)\/items$/.exec(url.pathname);
      if (ds) return json(runs[Number(ds[1]) - 1]!.rows);
      if (url.pathname.endsWith("/users/me/limits")) return json({ data: { current: { monthlyUsageUsd: 1.5 }, limits: { maxMonthlyUsageUsd: 5 } } });
    }
    if (url.host === "oauth2.googleapis.com") return json({ access_token: "yt" });
    if (url.pathname === "/youtube/v3/search") return json({ items: net.youtube.map((v) => ({ id: { videoId: v.id } })) });
    if (url.pathname === "/youtube/v3/videos") {
      return json({ items: net.youtube.map((v) => ({ id: v.id, snippet: { title: `шортс ${v.id}`, channelTitle: "канал", publishedAt: ago(2) }, statistics: { viewCount: String(v.views) }, contentDetails: { duration: "PT45S" } })) });
    }
    if (url.host === "api.anthropic.com") {
      const c = body.messages[0].content;
      const verdicts = net.topic!(typeof c === "string" ? c : c.at(-1).text, typeof c === "string" ? 0 : c.filter((x: any) => x.type === "image").length);
      if (!verdicts) return json({ type: "error", error: { type: "invalid_request_error", message: "нет ответа" } }, 400);
      return json({ id: "m", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 100 },
        content: [{ type: "text", text: JSON.stringify({ verdicts: verdicts.map((v, i) => ({ video: i + 1, ...v })) }) }] });
    }
    if (url.host === "p16.tiktokcdn.com") return new Response(Buffer.from([0xff, 0xd8, 0xff, 1]));
    if (url.host === "v16.tiktokcdn.com") return new Response(`WEBVTT\n\n00:00.000 --> 00:01.000\n${net.vtt[url.pathname] ?? `субтитры ${url.pathname.slice(1, 3)}`}`);
    if (url.host === "scontent.cdninstagram.com") return new Response("видео", { headers: { "content-type": "video/mp4" } });
    if (url.pathname === "/v1/audio/transcriptions") {
      expect(temp()).toHaveLength(1); // звук на диске только во время расшифровки
      return json({ text: "речь из рилса", languages: [{ code: "ru" }] });
    }
    throw new Error(`лишний запрос ${url}`);
  };
  const collect = async () => {
    enqueueDigest(t.ctx, null);
    const line = await runNextDigest(t.ctx);
    return { line, d: digestView(t.ctx).digest! };
  };
  const videos = () => t.db.prepare("SELECT * FROM digest_videos ORDER BY id").all() as any[];
  const notes = () => t.db.prepare("SELECT title, body FROM notifications WHERE kind = 'ideas_error' ORDER BY id").all() as { title: string; body: string }[];
  const addAdmin = () => t.db.prepare("INSERT INTO people (display_name, role, created_at) VALUES ('А', 'admin', '')").run();
  return { t, net, calls, runs, collect, videos, notes, addAdmin, temp };
}

describe("сбор выпуска", () => {
  beforeEach(() => void removeLeftovers());
  const TOPICS = [topic("a", "чип тюнинг", ["#чиптюнинг"]), topic("b", "диагностика")];

  it("критерии 1, 2, 5: список по правилам, по хештегу тоже, тексты есть, звука на диске нет; повтор — без показанных", async () => {
    const x = setup(TOPICS);
    x.net.tiktok = () => [ttRow("чип тюнинг", "1"), ttRow("#чиптюнинг", "2", { views: 200_000 }), ttRow("диагностика", "3", { views: 500 }), { noResults: true }];
    x.net.instagram = () => [igRow("диагностика", "ig1"), igRow("чиптюнинг", "ig2", { playCount: 30_000 }), { recordType: "notice", message: "ничего" }, igRow("диагностика", "фото", { playCount: null, videoDuration: null, type: "photo" })];
    const { d } = await x.collect();
    expect(d.status).toBe("collected");
    expect(d.notes).toEqual([]);
    expect(d.topics.map((t) => [t.name, t.videos.map((v) => v.url.split("/").filter(Boolean).pop())])).toEqual([["Тема a", ["2", "1", "ig2"]], ["Тема b", ["ig1"]]]);
    const rows = x.videos();
    expect(rows.find((v) => v.external_id === "2")).toMatchObject({ query: "#чиптюнинг", views_per_day: 66667, transcript: "субтитры ru", transcript_from: "subtitles" });
    expect(rows.find((v) => v.external_id === "ig2")).toMatchObject({ query: "#чиптюнинг", topic_id: "a" }); // сборщик вернул хештег без «#»
    expect(rows.find((v) => v.external_id === "ig1")).toMatchObject({ transcript: "речь из рилса", transcript_from: "audio", likes: null });
    expect(x.temp()).toEqual([]);
    expect(d).toMatchObject({ apifyUsd: 0.06, credit: { usedUsd: 1.5, maxUsd: 5 } });
    expect(d.sources.map((r) => [r.source, r.status])).toEqual([["tiktok", "ok"], ["instagram", "ok"], ["youtube", "ok"]]);

    const again = await x.collect();
    expect(again.d.status).toBe("collected");
    expect(again.d.topics.flatMap((t) => t.videos)).toEqual([]);
    expect(x.videos()).toHaveLength(4);
  });

  it("запуски: предел суммы и роликов у каждого, запросы делятся по лимиту сборщика", async () => {
    const x = setup(defaultSettings().ideas.topics);
    x.net.tiktok = (w) => [ttRow(w[0]!, w[0]!)];
    x.net.instagram = (w) => [igRow(w[0]!, w[0]!)];
    await x.collect();
    const tt = x.runs.filter((r) => r.actor === "xmolodtsov/tiktok-search-scraper");
    const ig = x.runs.filter((r) => r.actor === "seemuapps/instagram-keyword-posts-scraper");
    expect(tt.map((r) => r.input.keywords.length)).toEqual([10, 10]);
    expect(ig.map((r) => r.input.keywords.length)).toEqual([5]);
    expect(tt[0]!.input).toMatchObject({ maxItems: 100, maxItemsPerKeyword: 10, dateRange: "THIS_WEEK" });
    expect(ig[0]!.input).toMatchObject({ maxPostsPerKeyword: 10, dateFrom: "7 days" });
    expect(tt[0]!.query.get("maxTotalChargeUsd")).toBe("0.04");
    expect(ig[0]!.query.get("maxTotalChargeUsd")).toBe("0.2");
  });

  it("бесплатный Instagram — один запуск на выпуск, даже если в Настройках запросов больше: второй подряд он не выполняет", async () => {
    const x = setup(defaultSettings().ideas.topics, { queriesInstagram: 10 });
    x.net.instagram = (w) => [igRow(w[0]!, w[0]!)];
    const { d } = await x.collect();
    expect(x.runs.filter((r) => r.actor.includes("instagram")).map((r) => r.input.keywords.length)).toEqual([5]);
    expect(d.sources.find((r) => r.source === "instagram")).toMatchObject({ status: "ok", queries: 5 });
    const s = defaultSettings().ideas;
    expect(queriesFor({ ...s, queriesInstagram: 30, actorInstagram: "apidojo/instagram-scraper" }, "instagram")).toBe(30);
  });

  it("платный сборщик apidojo — выбором в Настройках: один запрос на запуск, пустое слово — не сбой", async () => {
    const x = setup(TOPICS, { actorTiktok: "apidojo/tiktok-scraper", actorInstagram: "apidojo/instagram-scraper" });
    x.net.tiktok = (w) => (w[0] === "диагностика" ? [{ noResults: true }] : [ttRow("", w[0]!, { keyword: undefined })]);
    x.net.instagram = (w) => [{ code: `c${w[0]!.length}`, url: "https://www.instagram.com/p/c/", createdAt: ago(1), caption: "a #b", owner: { username: "u" }, video: { duration: 10, playCount: 20_000, url: "https://scontent.cdninstagram.com/v.mp4" } }];
    const { d } = await x.collect();
    expect(d.notes).toEqual([]);
    expect(x.runs.filter((r) => r.actor.includes("tiktok")).map((r) => r.input.hashtags ?? r.input.keywords)).toEqual([["чип тюнинг"], ["диагностика"], ["чиптюнинг"]]);
    expect(x.runs.find((r) => r.input.startUrls)?.input).toMatchObject({ getReels: true, maxItems: 10 });
    expect(x.videos().filter((v) => v.source === "tiktok").map((v) => v.query).sort()).toEqual(["#чиптюнинг", "чип тюнинг"]);
    expect(x.runs.filter((r) => r.actor.includes("instagram"))).toHaveLength(3);
    expect(x.videos().filter((v) => v.source === "instagram").length).toBeGreaterThan(0);
  });

  it("YouTube собирается всегда: по фразам и хештегам, без расшифровки, регион KZ — только для кириллицы", async () => {
    const x = setup([{ ...topic("a", "чип тюнинг", ["#чиптюнинг", "#pov"]), phrases: ["mechanic POV"] }]);
    x.net.tiktok = () => [ttRow("чип тюнинг", "1")];
    x.net.instagram = () => [igRow("чип тюнинг", "ig1")];
    x.net.youtube = [{ id: "y1", views: 400_000 }, { id: "y2", views: 100 }];
    const { d } = await x.collect();
    expect(d.notes).toEqual([]);
    expect(x.videos().map((v) => [v.source, v.external_id, v.transcript])).toEqual([["youtube", "y1", null], ["instagram", "ig1", "речь из рилса"], ["tiktok", "1", "субтитры ru"]]);
    expect(x.videos()[0].transcript_note).toBe("ролики YouTube — без расшифровки");
    const asked = x.calls.filter((c) => c.url.pathname === "/youtube/v3/search").map((c) => c.url.searchParams);
    expect(Object.fromEntries(asked.map((q) => [q.get("q"), q.get("regionCode")]))).toEqual({ "mechanic POV": null, "чип тюнинг": "KZ", "#чиптюнинг": "KZ", "#pov": null });
    expect(asked.every((q) => q.get("order") === "viewCount")).toBe(true);
  });

  it("поисков YouTube за выпуск — не больше, чем в Настройках; YouTube бесплатный и в цену не входит", async () => {
    const x = setup(defaultSettings().ideas.topics);
    await x.collect();
    expect(x.calls.filter((c) => c.url.pathname === "/youtube/v3/search")).toHaveLength(15);
    const s = defaultSettings().ideas;
    expect(digestCost({ ...s, youtube: false })).toEqual(digestCost(s));
  });

  it("критерий 3: TikTok выключен → его места берут Instagram и YouTube, пометка, без Уведомления", async () => {
    const x = setup(TOPICS, { tiktok: false });
    x.addAdmin();
    x.net.instagram = () => [igRow("диагностика", "ig1")];
    x.net.youtube = [{ id: "y1", views: 400_000 }];
    const { d } = await x.collect();
    expect(d.notes).toEqual(["⚠️ TikTok выключен в Настройках"]);
    expect(x.runs.every((r) => r.actor.includes("instagram"))).toBe(true);
    expect(x.videos().map((v) => v.external_id)).toEqual(["y1", "ig1"]);
    expect(x.notes()).toEqual([]);
  });

  it("исчерпанный лимит (успешный пустой ответ) — «не собрано»: остальные Площадки, пометка и Уведомление Админу", async () => {
    const x = setup(TOPICS);
    x.addAdmin();
    x.net.message = "Free plan: monthly limit reached";
    x.net.instagram = () => [igRow("диагностика", "ig1")];
    x.net.youtube = [{ id: "y1", views: 400_000 }];
    const { d } = await x.collect();
    expect(d.status).toBe("collected");
    expect(d.sources.map((r) => [r.source, r.status])).toEqual([["tiktok", "failed"], ["instagram", "ok"], ["youtube", "ok"]]);
    expect(d.notes).toEqual(["⚠️ TikTok сегодня не собран"]);
    expect(x.videos()).toHaveLength(2);
    expect(x.notes()).toHaveLength(1);
    expect(x.notes()[0]!.title).toBe("Подборка идей собрана не полностью");
    expect(x.notes()[0]!.body).toMatch(/TikTok сегодня не собран.*\nTikTok: пустой ответ.*Free plan: monthly limit reached/);
  });

  it("YouTube не ответил или выключен — выпуск выходит с пометкой", async () => {
    const x = setup(TOPICS);
    x.t.ctx.secrets.write("GOOGLE_REFRESH_TOKEN", "", NOW); // YouTube не подключён
    x.net.tiktok = () => [ttRow("чип тюнинг", "1")];
    x.net.instagram = () => [igRow("диагностика", "ig1")];
    expect((await x.collect()).d).toMatchObject({ status: "collected", notes: ["⚠️ YouTube сегодня не собран"] });
    const y = setup(TOPICS, { youtube: false });
    y.net.tiktok = () => [ttRow("чип тюнинг", "1")];
    y.net.instagram = () => [igRow("диагностика", "ig1")];
    expect((await y.collect()).d.notes).toEqual(["⚠️ YouTube выключен в Настройках"]);
    expect(y.calls.some((c) => c.url.host.includes("googleapis"))).toBe(false);
  });

  it("часть запусков не удалась — ролики остальных остаются, «собран не полностью», старт не повторяется", async () => {
    const x = setup(defaultSettings().ideas.topics);
    x.addAdmin();
    let n = 0;
    x.net.start = (a) => (a.includes("tiktok") && ++n === 1 ? "сеть" : undefined);
    x.net.tiktok = (w) => [ttRow(w[0]!, "1")];
    x.net.instagram = (w) => [igRow(w[0]!, "ig1")];
    const { d } = await x.collect();
    expect(n).toBe(2);
    expect(d.sources[0]).toMatchObject({ status: "partial", received: 1 });
    expect(d.notes).toEqual(["⚠️ TikTok собран не полностью"]);
    expect(x.videos()).toHaveLength(2);
    expect(x.notes()).toHaveLength(1);
  });

  it("суммы Apify длинной дробью разбираются: ролики и цена на месте (первый настоящий сбор 25.12.2026)", async () => {
    const x = setup(TOPICS);
    x.net.sums = '"usage":{"ACTOR_COMPUTE_UNITS":0.00012345678901234567},"usageUsd":{"DATASET_WRITES":0.000050000000000000002},"usageTotalUsd":0.030000000000000002';
    x.net.tiktok = () => [ttRow("чип тюнинг", "1")];
    x.net.instagram = () => [igRow("диагностика", "ig1", { videoDuration: 20.533000946044922 })];
    const { d } = await x.collect();
    expect(d.sources.map((r) => [r.status, r.error])).toEqual([["ok", null], ["ok", null], ["ok", null]]);
    expect(d.apifyUsd).toBe(0.06);
    expect(x.videos()).toHaveLength(2);
  });

  it("ответ о запуске не разобран — ошибка говорит об этом прямо, а не «HTTP 201»", async () => {
    const x = setup(TOPICS);
    x.addAdmin();
    x.net.sums = '"usageTotalUsd":сломано';
    const { d } = await x.collect();
    expect(d.sources[0]!.error).toBe("Apify: не удалось разобрать ответ — запуск мог начаться и списать деньги, проверьте его в Apify");
    expect(x.runs.filter((r) => r.actor.includes("tiktok"))).toHaveLength(1); // повторно не запускаем
    expect(x.notes()[0]!.body).not.toMatch(/HTTP 201/);
  });

  it("упёрся в предел суммы или время — оплаченные ролики всё равно забираем", async () => {
    const x = setup(TOPICS);
    x.net.runStatus = "ABORTED";
    x.net.tiktok = () => [ttRow("чип тюнинг", "1")];
    x.net.instagram = () => [igRow("диагностика", "ig1")];
    const { d } = await x.collect();
    expect(d.sources.map((r) => r.status)).toEqual(["partial", "partial", "ok"]);
    expect(x.videos()).toHaveLength(2);
  });

  it("не ответил никто — выпуск «не собран», ключ в текст ошибки не попадает", async () => {
    const x = setup(TOPICS);
    x.addAdmin();
    x.net.start = () => ({ status: 402, body: { error: { message: "Monthly usage hard limit exceeded" } } });
    x.t.ctx.secrets.write("GOOGLE_REFRESH_TOKEN", "", NOW); // YouTube не подключён
    const { d, line } = await x.collect();
    expect(d.status).toBe("failed");
    expect(line).toMatch(/Monthly usage hard limit exceeded/);
    expect(JSON.stringify([d, x.notes()])).not.toContain("секрет");
  });

  it("сбой текста ролика выпуск не роняет, звук удаляется и при ошибке", async () => {
    const x = setup(TOPICS);
    x.net.tiktok = () => [ttRow("чип тюнинг", "1", { subtitleInformation: null })];
    x.net.instagram = () => [igRow("диагностика", "ig1", { videoUrl: "https://127.0.0.1/v.mp4" }), igRow("диагностика", "ig2")];
    x.t.audio.result = { ok: false, noAudio: false, reason: "ffmpeg сломался" };
    await x.collect();
    const note = (id: string) => x.videos().find((v) => v.external_id === id).transcript_note;
    expect(note("1")).toBe("у ролика нет субтитров");
    expect(note("ig1")).toMatch(/ссылка не годится/);
    expect(note("ig2")).toBe("ffmpeg сломался");
    expect(x.temp()).toEqual([]);
  });

  it("перезапуск посреди выпуска: платный сбор не повторяется, остатки звука удаляются, Админ узнаёт", async () => {
    const x = setup(TOPICS);
    x.addAdmin();
    const id = enqueueDigest(x.t.ctx, null);
    x.t.db.prepare("UPDATE digests SET status = 'running' WHERE id = ?").run(id);
    fs.mkdtempSync(`${os.tmpdir()}/cf-ideas-`);
    expect(await resetStaleDigests(x.t.ctx)).toBe(1);
    expect(x.temp()).toEqual([]);
    expect(await runNextDigest(x.t.ctx)).toBeNull();
    expect(x.runs).toHaveLength(0);
    expect(x.notes()[0]!.body).toMatch(/перезапуск/);
  });
});

describe("«Собрать сейчас» в панели", () => {
  let t: T;
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: Browser;
  beforeEach(async () => {
    t = makeCtx();
    app = await makeApp(t);
    admin = await installAdmin(t, app);
  });

  it("Админ видит цену и ставит выпуск в очередь; второй, пока идёт первый, — нельзя; в Журнале строка", async () => {
    const before = await admin.get("/api/digests/last");
    expect(before.json).toMatchObject({ digest: null });
    expect(before.json.cost.usd).toBeCloseTo(0.26, 2);
    const r = await admin.post("/api/digests");
    expect(r.json.digest).toMatchObject({ status: "queued" });
    expect(t.fetchCalls.some((c) => c.url.includes("apify"))).toBe(false); // собирает работник
    expect((await admin.post("/api/digests")).status).toBe(400);
    expect((t.db.prepare("SELECT summary FROM audit_log ORDER BY id DESC LIMIT 1").get() as any).summary).toBe("Подборка идей: «Собрать сейчас», выпуск №1");
  });

  it("без входа — закрыто; Уведомление о сбое ведёт в Настройки", async () => {
    const anon = new Browser(app);
    expect((await anon.post("/api/digests")).status).toBe(401);
    expect((await anon.get("/api/digests/last")).status).toBe(401);
    await admin.post("/api/digests");
    await runNextDigest(t.ctx); // токена Apify и YouTube нет — не собрано
    expect(t.telegram.lastTo(ADMIN_TG)!.text).toMatch(/Подборка идей не собрана[\s\S]*не задан токен[\s\S]*\/settings\/ideas/);
  });
});

// ---------- проверка темы: ролики выпуска 29.12.2026

describe("проверка темы", () => {
  beforeEach(() => void removeLeftovers());
  const FERRIS = "POV: THE FERRIS WHEEL LOCKED US IN";
  const MALAY = "Alhamdulillah kereta dah jumpe";
  const CARTOON = "Хочешь такой мультик про себя или свой бизнес?";
  const EYES = "Глаза Закрыли?";
  const SPEECH: Record<string, string> = {
    [FERRIS]: "we are stuck in the cabin", [MALAY]: "polis jumpa kereta saya", [CARTOON]: "почему болт стоит пять тысяч, спорит клиент с мастером", [EYES]: "смотри, какая жижа из мотора",
  };
  const row = (id: string, title: string, views: number) => ttRow("чип тюнинг", id, { title, views, subtitleInformation: [{ caption_format: "webvtt", language_code: "rus", url: `https://v16.tiktokcdn.com/${id}.vtt` }] });
  /** Блоки «Ролик N…» запроса. */
  const blocks = (p: string) => p.split(/\n\n/).filter((b) => /^Ролик \d+\./.test(b));
  // Настоящий ИИ здесь не спрашиваем: заглушка решает по тому же, что дают ему, — сначала подпись, потом речь.
  const judge = (p: string) =>
    blocks(p).map((b) => {
      const late = b.includes("Речь:");
      if (b.includes("FERRIS")) return { about: "no", why: "Кабина колеса — обозрения." };
      if (/polis|горы/.test(b)) return { about: "no", why: "Нашли угнанную машину." };
      return late && /болт|мотора|ремонт/.test(b) ? { about: "service", why: "Про сервис." } : { about: "unclear", why: "Непонятно." };
    });
  const start = (over: Partial<IdeasSettings> = {}) => {
    const x = setup([topic("a", "чип тюнинг")], { instagram: false, youtube: false, ...over }, { ANTHROPIC_API_KEY: "k" });
    const list = [row("1", FERRIS, 900_000), row("2", MALAY, 800_000), row("3", CARTOON, 700_000), row("4", EYES, 600_000), row("5", "ремонт", 50_000)];
    x.net.tiktok = () => list;
    list.forEach((r: any) => (x.net.vtt[`/${r.id}.vtt`] = SPEECH[r.title] ?? "ремонт турбины"));
    const asked: { prompt: string; images: number }[] = [];
    x.net.topic = (prompt, images) => (asked.push({ prompt, images }), judge(prompt));
    return { ...x, asked, list };
  };
  const ids = (x: ReturnType<typeof start>) => x.videos().map((v) => v.external_id);

  it("колесо обозрения и найденная машина отсеяны, мультик и «Глаза Закрыли?» остались, на место отсеянного взят следующий", async () => {
    const x = start({ perTopic: 3 });
    const { d } = await x.collect();
    expect(ids(x)).toEqual(["3", "4", "5"]);
    expect(d.dropped.map((v) => [v.title, v.by, v.why, v.query])).toEqual([[FERRIS, "caption", "Кабина колеса, обозрения.", "чип тюнинг"], [MALAY, "content", "Нашли угнанную машину.", "чип тюнинг"]]);
    expect(d.topicError).toBeNull();
    // Подписи всех, потом речь и обложки выбранных, потом только замена: проверенных второй раз не спрашиваем.
    expect(x.asked.map((a) => [blocks(a.prompt).length, a.images])).toEqual([[5, 0], [3, 3], [1, 1]]);
    expect(x.asked[0]!.prompt).not.toContain("Речь:");
    // Речь явно чужого ролика не скачиваем.
    expect(x.calls.some((c) => c.url.pathname === "/1.vtt")).toBe(false);
    expect(x.t.db.prepare("SELECT DISTINCT task, model FROM ai_usage").all()).toEqual([{ task: "ideas_topic", model: "claude-sonnet-5-6" }]);
    // Обложка сохранена сразу; отсеянные в следующем выпуске не проверяются и не показываются.
    expect(d.topics[0]!.videos.every((v) => v.cover)).toBe(true);
    const n = x.asked.length;
    await x.collect();
    expect(x.asked).toHaveLength(n);
    expect(ids(x)).toHaveLength(3);
  });

  it("подходящих мало — выпуск короче; добор замены ограничен", async () => {
    const x = start({ perTopic: 1, maxPerDigest: 1 });
    x.net.tiktok = () => Array.from({ length: 9 }, (_, i) => row(`m${i}`, `видео ${i}`, 900_000 - i));
    x.net.topic = (prompt) => (x.asked.push({ prompt, images: 0 }), blocks(prompt).map(() => ({ about: prompt.includes("Речь:") ? "no" : "unclear", why: "" })));
    const { d } = await x.collect();
    expect(d.status).toBe("collected");
    expect(ids(x)).toEqual([]);
    expect(d.dropped).toHaveLength(3);
    expect(x.asked).toHaveLength(4);
  });

  it("проверка не ответила — выпуск выходит полным, причина записана", async () => {
    const x = start();
    x.net.topic = () => null;
    const { d } = await x.collect();
    expect(d.status).toBe("collected");
    expect(ids(x)).toEqual(["1", "2", "3"]);
    expect(d.topicError).toContain("нет ответа");
    expect(d.dropped).toEqual([]);
  });

  it("оборудование при прочих равных выше сервиса, но громкий сервис остаётся", async () => {
    const pick = async (service: number) => {
      const x = start({ maxPerDigest: 1 });
      x.net.tiktok = () => [row("s", "ремонт шутка", service), row("e", "сканер в работе", 100_000)];
      x.net.topic = (prompt) => blocks(prompt).map((b) => ({ about: b.includes("сканер в работе") ? "equipment" : "service", why: "" }));
      await x.collect();
      return ids(x);
    };
    expect(await pick(150_000)).toEqual(["e"]);
    expect(await pick(250_000)).toEqual(["s"]);
  });

  it("битая обложка проверку не срывает: второй раз без картинок", async () => {
    const x = start();
    x.net.topic = (prompt, images) => (images ? null : judge(prompt));
    const { d } = await x.collect();
    expect(d.topicError).toBeNull();
    expect(ids(x)).toEqual(["3", "4", "5"]);
  });

  it("выключено в Настройках — ИИ не спрашиваем", async () => {
    const x = start({ autoOnly: false });
    await x.collect();
    expect(x.asked).toEqual([]);
    expect(ids(x)).toEqual(["1", "2", "3"]);
  });

  it("ответ ИИ: чужие номера и слова не принимаются, пустой — ошибка", () => {
    expect([...parseTopicVerdicts({ verdicts: [{ video: 1, about: "no", why: "а — б" }, { video: 9, about: "no", why: "" }, { video: 2, about: "yes", why: "" }] }, 2)]).toEqual([[1, { about: "no", why: "а, б" }]]);
    expect(() => parseTopicVerdicts({ verdicts: [] }, 2)).toThrow("не ответил");
  });
});
