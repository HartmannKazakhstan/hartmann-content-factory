// Часть 6 «Площадки» (тикет 30): план выхода, работник, автоповтор и «Ошибка», «Повторить», «Ждёт подключения» и выход
// после переподключения, правка вышедших, подключение через OAuth со state, подписанные ссылки, продление доступа.
// Площадки — FakeAdapter, внешние API — заглушка fetch: наружу ничего не уходит.
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { accessState } from "../src/domain/publication.ts";
import type { Platform } from "../src/domain/types.ts";
import { FakeAdapter, failure } from "../src/platforms/adapter.ts";
import { metaError, parseJsonSafe } from "../src/platforms/http.ts";
import { getPerson } from "../src/services/people.ts";
import { getConnection, renewAccess } from "../src/services/platforms.ts";
import { mediaUrl, publicationsOf, runNextPublication } from "../src/services/publications.ts";
import { runNextTextJob } from "../src/services/texts.ts";
import { createVideo, getVideo } from "../src/services/videos.ts";
import { ADMIN_TG, Browser, installAdmin, makeApp, makeCtx, type T } from "./helpers.ts";

type App = Awaited<ReturnType<typeof makeApp>>;
const ALL: Platform[] = ["telegram", "youtube", "facebook", "instagram", "threads", "tiktok"];

describe("правила", () => {
  it("большие ID Meta не теряют точность", () => {
    const j = parseJsonSafe('{"user_id": 17841400000000719, "id": "17841400000000719", "n": 12, "s": "a 12345678901234567 b"}');
    expect(j.user_id).toBe("17841400000000719");
    expect(j.n).toBe(12);
    expect(j.s).toBe("a 12345678901234567 b");
    expect(parseJsonSafe('{"a": -17841400000000719, "b": [17841400000000719, 1]}')).toEqual({ a: "-17841400000000719", b: ["17841400000000719", 1] });
  });
  it("длинная дробь — число, а не ID: ответ не ломается", () => {
    expect(parseJsonSafe('{"usd":0.00012345678901234567,"n":[-1.2345678901234567, 20.533000946044922],"e":1.2345678901234567e-5,"id":17841400000000719}')).toEqual({
      usd: 0.00012345678901234567, n: [-1.2345678901234567, 20.533000946044922], e: 1.2345678901234567e-5, id: "17841400000000719",
    });
  });
  it("ошибки видны полностью: debug_info rupload, причина сбоя связи", () => {
    const e = metaError({ status: 400, body: { debug_info: { retriable: false, message: "Missing file_size header" } }, headers: new Headers() }, "Facebook: файл не принят");
    expect(e.message).toBe("Facebook: файл не принят: Missing file_size header");
    const err = new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
    expect(failure(err).error).toBe("сбой связи: fetch failed (ECONNRESET: read ECONNRESET)");
  });
  it("доступ: продлить за 10 дней, предупредить за 7, истёк", () => {
    const now = new Date("2026-12-22T00:00:00Z");
    const in_ = (d: number) => new Date(now.getTime() + d * 86_400_000);
    expect(accessState(null, now)).toBe("ok");
    expect(accessState(in_(30), now)).toBe("ok");
    expect(accessState(in_(9), now)).toBe("renew");
    expect(accessState(in_(6), now)).toBe("warn");
    expect(accessState(in_(-1), now)).toBe("expired");
  });
});

describe("Публикации", () => {
  let t: T;
  let app: App;
  let admin: Browser;
  let fakes: Record<Platform, FakeAdapter>;

  beforeEach(async () => {
    t = makeCtx({ env: { TELEGRAM_BOT_TOKEN: "123:abc" } });
    t.config.aiFake = true;
    fakes = Object.fromEntries(ALL.map((p) => [p, new FakeAdapter(p)])) as Record<Platform, FakeAdapter>;
    t.ctx.adapters = fakes;
    app = await makeApp(t);
    admin = await installAdmin(t, app);
  });

  const adminId = () => (t.db.prepare("SELECT id FROM people WHERE login = 'timur'").get() as { id: number }).id;
  const newVideo = async (platforms: Platform[], time: any = { kind: "now" }) => {
    const file = path.join(t.dir, `v-${Math.random()}.mp4`);
    fs.writeFileSync(file, "video bytes");
    const id = createVideo(t.ctx, getPerson(t.ctx, adminId())!, {
      source: "panel",
      comment: "Диагностика Camry",
      file: { path: file, name: "camry.mp4", size: 11, probe: { container: "MP4", videoCodec: "H264", width: 1080, height: 1920, durationSec: 30 } },
      choice: { platforms, time },
    }).id;
    while (await runNextTextJob(t.ctx)) {
      /* тексты */
    }
    return id;
  };
  const runAll = async () => {
    for (const p of ALL) while (await runNextPublication(t.ctx, p)) {
      /* очередь */
    }
  };
  const pub = (videoId: number, p: Platform) => publicationsOf(t.ctx, videoId).find((x) => x.platform === p)!;

  it("1. Видео Админа «сейчас» выходит на все 6 Площадок, ссылки в карточке, Видео завершено", async () => {
    const id = await newVideo(ALL);
    expect(getVideo(t.ctx, id)!.status).toBe("approved");
    expect(publicationsOf(t.ctx, id)).toHaveLength(6);
    await runAll();
    for (const p of ALL) {
      expect(pub(id, p).status).toBe("published");
      expect(fakes[p].calls).toHaveLength(1);
      expect(fakes[p].calls[0]!.text).toMatch(/\S/);
    }
    expect(fakes.instagram.calls[0]!.videoUrl).toMatch(/^https:\/\/content\.test\/media\/\d+\.\d+\.[\w-]{32}\/video\.mp4$/);
    expect(getVideo(t.ctx, id)!.status).toBe("completed");
    const card = (await admin.get(`/api/videos/${id}`)).json;
    expect(card.publications.youtube).toMatchObject({ status: "published", url: expect.stringContaining("example.test") });
    const n = t.db.prepare("SELECT title FROM notifications WHERE kind = 'all_published'").all() as { title: string }[];
    expect(n).toHaveLength(1);
  });

  it("точное время в будущем — Публикация ждёт его", async () => {
    const id = await newVideo(["telegram"], { kind: "exact", at: "2026-12-21T12:00:00Z" });
    await runAll();
    expect(pub(id, "telegram").status).toBe("scheduled");
    t.advance(3 * 3600_000 + 1000);
    await runAll();
    expect(pub(id, "telegram").status).toBe("published");
  });

  it("3. Ошибка Площадки → 3 повтора по 10 мин, «Ошибка», Уведомление; остальные не задеты; «Повторить» работает", async () => {
    fakes.facebook.script = Array(4).fill({ ok: false, error: "Video processing failed" });
    const id = await newVideo(["facebook", "telegram"]);
    await runAll();
    expect(pub(id, "telegram").status).toBe("published");
    expect(pub(id, "facebook")).toMatchObject({ status: "scheduled", attempts: 1 });
    for (let i = 0; i < 3; i++) {
      await runAll(); // рано — ждёт 10 минут
      t.advance(10 * 60_000);
      await runAll();
    }
    expect(fakes.facebook.calls).toHaveLength(4);
    expect(pub(id, "facebook")).toMatchObject({ status: "error", attempts: 4, error: "Video processing failed" });
    expect(t.telegram.lastTo(ADMIN_TG)!.text).toMatch(/Ошибка Публикации · Facebook/);
    expect(getVideo(t.ctx, id)!.status).toBe("approved");

    const r = await admin.post(`/api/publications/${pub(id, "facebook").id}/retry`, {});
    expect(r.status).toBe(200);
    await runAll();
    expect(pub(id, "facebook").status).toBe("published");
    expect(getVideo(t.ctx, id)!.status).toBe("completed");
  });

  it("2. Доступ истёк → «Ждёт подключения», после переподключения выходит сама", async () => {
    t.db.prepare("INSERT INTO platform_connections (platform, status, account, account_id, updated_at) VALUES ('threads', 'connected', '@hartmann.kz', '1', ?)").run(new Date().toISOString());
    fakes.threads.script = [{ ok: false, error: "Threads: Error validating access token", accessExpired: true }];
    const id = await newVideo(["threads"]);
    await runAll();
    expect(pub(id, "threads").status).toBe("waiting_connection");
    expect(getConnection(t.ctx, "threads")!.status).toBe("expired");
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'platform_expired'").get()).toEqual({ n: 1 });
    await runAll(); // ждёт, сама не выходит
    expect(fakes.threads.calls).toHaveLength(1);

    t.config.platformsFake = true; // «Подключить» без настоящего входа
    const c = await admin.post("/api/platforms/threads/connect", {});
    expect(c.json.done).toBe(true);
    expect(pub(id, "threads").status).toBe("scheduled");
    t.config.platformsFake = false;
    await runAll();
    expect(pub(id, "threads").status).toBe("published");
    expect(fakes.threads.calls).toHaveLength(2);
  });

  it("не подключённая Площадка без адаптера-заглушки → ждёт подключения", async () => {
    t.ctx.adapters = { ...fakes, youtube: undefined } as any;
    const id = await newVideo(["youtube"]);
    await runAll();
    expect(pub(id, "youtube")).toMatchObject({ status: "waiting_connection", error: "Площадка не подключена" });
    const card = (await admin.get(`/api/videos/${id}`)).json;
    expect(card.publications.youtube.can.connect).toBe(true);
  });

  it("4. Правка текста вышедшей: YouTube и Telegram — обновляется на Площадке; Instagram — нельзя", async () => {
    const id = await newVideo(["youtube", "telegram", "instagram"]);
    await runAll();
    t.advance(3 * 86_400_000); // пост старше 48 ч
    const body = { title: "Новый заголовок", body: "Новое описание", signature: "", hashtags: "#диагностика" };
    const yt = await admin.post(`/api/publications/${pub(id, "youtube").id}/text`, body);
    expect(yt.status).toBe(200);
    expect(fakes.youtube.updates[0]).toMatchObject({ title: "Новый заголовок", text: "Новое описание\n\n#диагностика" });
    const tg = await admin.post(`/api/publications/${pub(id, "telegram").id}/text`, body);
    expect(tg.status).toBe(200);
    expect(fakes.telegram.updates).toHaveLength(1);
    expect(yt.json.publications.youtube.textUpdatedAt).toBeTruthy();
    const ig = await admin.post(`/api/publications/${pub(id, "instagram").id}/text`, body);
    expect(ig.status).toBe(400);
    expect(ig.json.message).toMatch(/Instagram не даёт/);
    // Обычная правка вышедшей Площадки закрыта.
    const e = await admin.post(`/api/videos/${id}/texts/youtube`, body);
    expect(e.status).toBe(400);
  });

  it("отмена до выхода; вышедшую отменить нельзя", async () => {
    const id = await newVideo(["telegram", "youtube"], { kind: "exact", at: "2026-12-22T12:00:00Z" });
    const r = await admin.post(`/api/publications/${pub(id, "youtube").id}/cancel`, {});
    expect(r.json.publications.youtube.status).toBe("cancelled");
    t.advance(2 * 86_400_000);
    await runAll();
    expect(fakes.youtube.calls).toHaveLength(0);
    expect(getVideo(t.ctx, id)!.status).toBe("completed");
    expect((await admin.post(`/api/publications/${pub(id, "telegram").id}/cancel`, {})).status).toBe(400);
  });

  it("ждёт автоповтора — «Запланирована», её можно отменить, повтора не будет", async () => {
    fakes.facebook.script = [{ ok: false, error: "Facebook: файл не принят: HTTP 400" }];
    const id = await newVideo(["facebook"]);
    await runAll();
    const card = (await admin.get(`/api/videos/${id}`)).json;
    expect(card.publications.facebook).toMatchObject({ status: "scheduled", attempts: 1, can: { cancel: true } });
    const r = await admin.post(`/api/publications/${pub(id, "facebook").id}/cancel`, {});
    expect(r.status).toBe(200);
    t.advance(15 * 60_000);
    await runAll();
    expect(fakes.facebook.calls).toHaveLength(1);
    expect(pub(id, "facebook").status).toBe("cancelled");
  });

  it("одобренное до обновления Видео без Публикаций само не выходит", async () => {
    const id = await newVideo(["youtube"]);
    t.db.prepare("DELETE FROM publications WHERE video_id = ?").run(id); // как Видео, одобренные до Части 6
    await runAll();
    expect(fakes.youtube.calls).toHaveLength(0);
    expect(publicationsOf(t.ctx, id)).toHaveLength(0);
  });

  it("«Удалить с Площадки»: YouTube удаляется через API; Instagram — пометка; не Админ не может", async () => {
    const id = await newVideo(["youtube", "instagram"]);
    await runAll();
    let card = (await admin.get(`/api/videos/${id}`)).json;
    expect(card.publications.youtube.can.delete).toBe(true);
    expect(card.publications.instagram).toMatchObject({ can: { delete: false }, noDeleteNote: expect.stringMatching(/в приложении/) });
    const r = await admin.post(`/api/publications/${pub(id, "youtube").id}/delete`, {});
    expect(r.status).toBe(200);
    expect(fakes.youtube.removed).toEqual([pub(id, "youtube").external_id]);
    expect(r.json.publications.youtube).toMatchObject({ status: "deleted", statusLabel: "Удалена" });
    expect((await admin.post(`/api/publications/${pub(id, "instagram").id}/delete`, {})).status).toBe(400);
    expect((await admin.post(`/api/publications/${pub(id, "youtube").id}/delete`, {})).status).toBe(400); // уже удалена
    const log = t.db.prepare("SELECT summary FROM audit_log WHERE action = 'publication_deleted'").get() as { summary: string };
    expect(log.summary).toMatch(/YouTube: пост удалён/);
    // Ошибка Площадки — Публикация остаётся «Вышла»
    const id2 = await newVideo(["telegram"]);
    await runAll();
    fakes.telegram.removeScript = [{ ok: false, error: "Bad Request: message can't be deleted" }];
    const e = await admin.post(`/api/publications/${pub(id2, "telegram").id}/delete`, {});
    expect(e.status).toBe(400);
    expect(e.json.message).toMatch(/Telegram-канал не удалил пост/);
    expect(pub(id2, "telegram").status).toBe("published");
  });

  it("Buffer: пост ещё публикуется — спрашиваем позже, не считая это неудачей", async () => {
    fakes.tiktok.script = [{ ok: true, externalId: "b1", url: null, pending: true }, { ok: true, externalId: "b1", url: "https://www.tiktok.com/@hartmannkz/video/1" }];
    const id = await newVideo(["tiktok"]);
    await runAll();
    expect(pub(id, "tiktok")).toMatchObject({ status: "publishing", external_id: "b1", attempts: 0 });
    t.advance(2 * 60_000);
    await runAll();
    expect(pub(id, "tiktok")).toMatchObject({ status: "published", url: "https://www.tiktok.com/@hartmannkz/video/1" });
    expect(fakes.tiktok.calls).toHaveLength(1);
  });

  it("подписанная ссылка на файл: работает 24 ч, чужая подпись не проходит", async () => {
    const id = await newVideo(["instagram"]);
    const fileId = (t.db.prepare("SELECT id FROM video_files WHERE video_id = ?").get(id) as { id: number }).id;
    const url = new URL(mediaUrl(t.ctx, fileId));
    const ok = await app.inject({ method: "GET", url: url.pathname });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe("video bytes");
    const part = await app.inject({ method: "GET", url: url.pathname, headers: { range: "bytes=0-4" } });
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe("video");
    const bad = url.pathname.replace(/\.([\w-]{32})\//, (_m, s: string) => `.${s.slice(0, -1)}${s.endsWith("A") ? "B" : "A"}/`);
    expect((await app.inject({ method: "GET", url: bad })).statusCode).toBe(404);
    t.advance(25 * 3600_000);
    expect((await app.inject({ method: "GET", url: url.pathname })).statusCode).toBe(404);
  });
});

describe("подключение Площадок", () => {
  let t: T;
  let app: App;
  let admin: Browser;
  const replies: Record<string, unknown> = {};

  beforeEach(async () => {
    t = makeCtx({
      env: { TELEGRAM_BOT_TOKEN: "123:abc", GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsecret", THREADS_APP_ID: "tid", THREADS_APP_SECRET: "tsecret" },
      fetchReply: (url) => {
        const key = Object.keys(replies).find((k) => url.includes(k));
        return { status: 200, body: key ? replies[key] : {} };
      },
    });
    app = await makeApp(t);
    admin = await installAdmin(t, app);
  });

  const callback = (provider: string, query: string, cookies = admin.cookies) =>
    app.inject({ method: "GET", url: `/oauth/${provider}/callback?${query}`, headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ") } });

  it("YouTube: «Подключить» → вход Google со state → токен в .env, канал в Настройках, Журнал", async () => {
    replies["oauth2.googleapis.com/token"] = { access_token: "at", refresh_token: "rt-secret", scope: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.force-ssl https://www.googleapis.com/auth/yt-analytics.readonly" };
    replies["youtube/v3/channels"] = { items: [{ id: "UC123", snippet: { title: "Hartmann Kazakhstan" } }] };
    const r = await admin.post("/api/platforms/youtube/connect", {});
    const url = new URL(r.json.url);
    expect(url.host).toBe("accounts.google.com");
    expect(url.searchParams.get("scope")).toContain("youtube.force-ssl");
    expect(url.searchParams.get("access_type")).toBe("offline");
    const state = url.searchParams.get("state")!;

    // Чужой человек без входа с тем же state — отказ.
    const stranger = await callback("google", `code=c1&state=${state}`, {});
    expect(stranger.headers.location).toMatch(/error=/);
    // state одноразовый: после попытки чужака он сгорел — нужен новый.
    const again = await callback("google", `code=c1&state=${state}`);
    expect(again.headers.location).toMatch(/error=.*%D1%83%D1%81%D1%82%D0%B0%D1%80%D0%B5%D0%BB%D0%B0/); // «устарела»

    const r2 = await admin.post("/api/platforms/youtube/connect", {});
    const ok = await callback("google", `code=c2&state=${new URL(r2.json.url).searchParams.get("state")}`);
    expect(ok.statusCode).toBe(302);
    expect(ok.headers.location).toMatch(/^\/settings\/platforms\?connected=YouTube/);
    expect(fs.readFileSync(t.config.envFile, "utf8")).toMatch(/^GOOGLE_REFRESH_TOKEN=rt-secret$/m);
    expect(getConnection(t.ctx, "youtube")).toMatchObject({ status: "connected", account: "Hartmann Kazakhstan", account_id: "UC123" });
    const list = (await admin.get("/api/platforms")).json.connections;
    expect(list.youtube).toMatchObject({ status: "connected", account: "Hartmann Kazakhstan" });
    expect(JSON.stringify(list)).not.toContain("rt-secret");
    const log = t.db.prepare("SELECT summary FROM audit_log WHERE action = 'platform_connected'").get() as { summary: string };
    expect(log.summary).toContain("YouTube (Hartmann Kazakhstan)");
  });

  it("Threads: id аккаунта — строкой из /me, срок 60 дней; продление на 50-й день; без продления — предупреждение один раз", async () => {
    replies["graph.threads.net/oauth/access_token"] = { access_token: "short", user_id: 17841400000000719 };
    replies["graph.threads.net/access_token?"] = { access_token: "long-token", expires_in: 5_184_000 };
    replies["graph.threads.net/v1.0/me"] = { id: "17841400000000719", username: "hartmann.kz" };
    const r = await admin.post("/api/platforms/threads/connect", {});
    const state = new URL(r.json.url).searchParams.get("state")!;
    const ok = await callback("threads", `code=abc%23_&state=${state}`);
    expect(ok.headers.location).toMatch(/connected=Threads/);
    const c = getConnection(t.ctx, "threads")!;
    expect(c).toMatchObject({ account: "@hartmann.kz", account_id: "17841400000000719" });
    expect(new Date(c.expires_at!).getTime() - t.ctx.now().getTime()).toBe(60 * 86_400_000);

    replies["refresh_access_token"] = { access_token: "renewed", expires_in: 5_184_000 };
    t.advance(51 * 86_400_000);
    expect(await renewAccess(t.ctx)).toEqual(["threads: продлён"]);
    expect(fs.readFileSync(t.config.envFile, "utf8")).toMatch(/^THREADS_TOKEN=renewed$/m);

    replies["refresh_access_token"] = { error: { message: "temporary" } };
    t.advance(54 * 86_400_000); // осталось 6 дней
    await renewAccess(t.ctx);
    await renewAccess(t.ctx);
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'platform_expiring'").get()).toEqual({ n: 1 });
    t.advance(7 * 86_400_000);
    await renewAccess(t.ctx);
    expect(getConnection(t.ctx, "threads")!.status).toBe("expired");
  });

  it("подключает только Админ; без ключей — понятная ошибка", async () => {
    const r = await admin.post("/api/platforms/instagram/connect", {});
    expect(r.status).toBe(400);
    expect(r.json.message).toMatch(/ключи «Meta/);
    const anon = new Browser(app);
    expect((await anon.post("/api/platforms/youtube/connect", {})).status).toBe(401);
  });

  it("Отключить: токен стёрт из .env, Площадка «не подключена»", async () => {
    t.config.platformsFake = true;
    await admin.post("/api/platforms/youtube/connect", {});
    t.ctx.secrets.write("GOOGLE_REFRESH_TOKEN", "rt", t.ctx.now());
    t.config.platformsFake = false;
    await admin.post("/api/platforms/youtube/disconnect", {});
    expect(t.ctx.secrets.has("GOOGLE_REFRESH_TOKEN")).toBe(false);
    expect(fs.readFileSync(t.config.envFile, "utf8")).toMatch(/^GOOGLE_REFRESH_TOKEN=$/m);
    expect(getConnection(t.ctx, "youtube")!.status).toBe("disconnected");
  });
});
