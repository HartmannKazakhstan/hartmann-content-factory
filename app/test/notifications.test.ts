// Часть 8 «Уведомления» (тикет 32): события таблицы тикета 09 + мониторинг и вход приходят нужному человеку в ленту;
// в Telegram — только отмеченные галочками; кнопки действий ведут на нужный экран, счётчик непрочитанных уменьшается.
// Площадки — FakeAdapter, ИИ — заглушка, Telegram — FakeTelegram: наружу ничего не уходит.
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { noteActions, noteLink } from "../src/domain/notify.ts";
import type { Platform } from "../src/domain/types.ts";
import { FakeAdapter } from "../src/platforms/adapter.ts";
import { handleUpdate } from "../src/services/bot.ts";
import { recordChecks } from "../src/services/monitor.ts";
import { getPerson } from "../src/services/people.ts";
import { markExpired } from "../src/services/platforms.ts";
import { publicationsOf, runNextPublication } from "../src/services/publications.ts";
import { runNextTextJob } from "../src/services/texts.ts";
import { createVideo } from "../src/services/videos.ts";
import { ADMIN_TG, Browser, installAdmin, linkIn, makeApp, makeCtx, startPayload, tokenFrom, type T } from "./helpers.ts";

type App = Awaited<ReturnType<typeof makeApp>>;
const ERZHAN = { id: 7001, first_name: "Ержан" };
const ALL: Platform[] = ["telegram", "youtube", "facebook", "instagram", "threads", "tiktok"];

describe("правила кнопок", () => {
  it("кнопки по виду Уведомления и ссылка для Telegram", () => {
    expect(noteActions("approval_waiting", { videoId: 5 }, true)).toEqual([{ label: "Открыть Одобрение", to: "/approval/5", tone: "p" }]);
    expect(noteActions("approval_waiting", { videoId: 5 }, false)).toEqual([{ label: "Карточка Видео", to: "/videos/5" }]);
    expect(noteActions("publish_error", { videoId: 5, publicationId: 9 }, true).map((a) => a.call ?? a.to))
      .toEqual(["/publications/9/retry", "/videos/5"]);
    expect(noteActions("platform_expired", { ref: "threads" }, true)[0]).toMatchObject({ label: "Подключить Threads", to: "/settings/platforms" });
    expect(noteLink("texts_error", { videoId: 3 })).toEqual({ label: "«Повторить» — в карточке Видео", to: "/videos/3" });
    expect(noteLink("login_new_device", {})).toMatchObject({ to: "/journal" });
  });
});

describe("Уведомления", () => {
  let t: T;
  let app: App;
  let admin: Browser;
  let erzhan: Browser;
  let erzhanId: number;
  let fakes: Record<Platform, FakeAdapter>;

  beforeEach(async () => {
    t = makeCtx({ env: { TELEGRAM_BOT_TOKEN: "123:abc" } });
    t.config.aiFake = true;
    fakes = Object.fromEntries(ALL.map((p) => [p, new FakeAdapter(p)])) as Record<Platform, FakeAdapter>;
    t.ctx.adapters = fakes;
    app = await makeApp(t);
    admin = await installAdmin(t, app);
    const inv = await admin.post("/api/invitations", { role: "operator" });
    await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, `/start ${startPayload(inv.json.link)}`));
    erzhan = new Browser(app);
    const r = await erzhan.post("/api/auth/create-login", { token: tokenFrom(linkIn(t.telegram.lastTo(ERZHAN.id)!.text)!), login: "erzhan", password: "пароль-оператора-1" });
    expect(r.status).toBe(200);
    erzhanId = (t.db.prepare("SELECT id FROM people WHERE login = 'erzhan'").get() as { id: number }).id;
  });

  const newVideo = async (platforms: Platform[]) => {
    const file = path.join(t.dir, `v-${Math.random()}.mov`);
    fs.writeFileSync(file, "video");
    const id = createVideo(t.ctx, getPerson(t.ctx, erzhanId)!, {
      source: "panel",
      comment: "Стенд развал-схождения",
      file: { path: file, name: "IMG_1.MOV", size: 1000, probe: { container: "MOV", videoCodec: "HEVC", width: 1080, height: 1920, durationSec: 48 } },
      choice: { platforms, time: { kind: "now" } },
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
  const kinds = async (b: Browser) => ((await b.get("/api/notifications")).json.items as { kind: string }[]).map((n) => n.kind).reverse();

  it("1. Каждое событие приходит нужному человеку в панель", async () => {
    fakes.facebook.script = Array(4).fill({ ok: false, error: "Video processing failed" });
    const id = await newVideo(["telegram", "facebook"]);
    expect(await kinds(admin)).toContain("approval_waiting");
    expect(await kinds(erzhan)).toEqual(["texts_ready"]);

    await admin.post(`/api/videos/${id}/approve`, { platforms: ["telegram", "facebook"], time: { kind: "now" } });
    await runAll();
    for (let i = 0; i < 3; i++) {
      t.advance(10 * 60_000);
      await runAll();
    }
    expect(await kinds(erzhan)).toEqual(["texts_ready", "approved", "published", "publish_error"]);
    expect(await kinds(admin)).toEqual(expect.arrayContaining(["approval_waiting", "publish_error"]));
    expect(await kinds(admin)).not.toContain("published"); // «вышла» — только автору

    // Повтор → вышла последняя → Админу сводка.
    await admin.post(`/api/publications/${publicationsOf(t.ctx, id).find((p) => p.platform === "facebook")!.id}/retry`, {});
    await runAll();
    expect(await kinds(admin)).toContain("all_published");
    expect(await kinds(erzhan)).not.toContain("all_published");

    // Доступ к Площадке, мониторинг, вход — только Админам.
    t.db.prepare("INSERT INTO platform_connections (platform, status, account, account_id, updated_at) VALUES ('threads', 'connected', '@hk', '1', ?)").run(new Date().toISOString());
    await markExpired(t.ctx, "threads", "токен отозван");
    await recordChecks(t.ctx, [{ id: "redis-server", label: "Redis", ok: false, detail: "не отвечает" }]);
    const phone = new Browser(app, "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile");
    await phone.post("/api/auth/login", { login: "erzhan", password: "пароль-оператора-1" });
    for (let i = 0; i < 5; i++) await phone.post("/api/auth/login", { login: "erzhan", password: "неверный-пароль" });
    const a = await kinds(admin);
    expect(a).toEqual(expect.arrayContaining(["platform_expired", "monitor_fail", "login_new_device", "login_locked"]));
    expect(await kinds(erzhan)).not.toEqual(expect.arrayContaining(["platform_expired"]));
    expect(await kinds(erzhan)).not.toContain("monitor_fail");

    // Отклонение и Доработка — автору, с причиной.
    const v2 = await newVideo(["telegram"]);
    await admin.post(`/api/videos/${v2}/rework`, { comment: "Перезапиши звук" });
    const notes = (await erzhan.get("/api/notifications")).json.items as { kind: string; body: string }[];
    expect(notes[0]).toMatchObject({ kind: "rework" });
    expect(notes[0]!.body).toMatch(/Перезапиши звук/);

    // Каждый видит только свои.
    const adminNote = (await admin.get("/api/notifications")).json.items[0].id as number;
    expect((await erzhan.post(`/api/notifications/${adminNote}/read`, {})).status).toBe(200);
    expect((await admin.get("/api/notifications")).json.items[0].unread).toBe(true);
  });

  it("2. В Telegram — только отмеченные галочками; в панели — всегда; отметка «отправлено в Telegram»", async () => {
    expect((await erzhan.post("/api/me/notify", { prefs: { published: false } })).status).toBe(200);
    expect((await admin.post("/api/me/notify", { prefs: { approval_waiting: false } })).status).toBe(200);
    const before = t.telegram.outbox.length;
    const id = await newVideo(["telegram"]);
    const adminTexts = t.telegram.outbox.slice(before).filter((m) => m.chatId === ADMIN_TG).map((m) => m.text);
    expect(adminTexts.some((x) => /ждёт Одобрения/.test(x))).toBe(false);
    const waiting = (await admin.get("/api/notifications")).json.items.find((n: { kind: string }) => n.kind === "approval_waiting");
    expect(waiting).toMatchObject({ telegram: false, need: true });

    await admin.post(`/api/videos/${id}/approve`, { platforms: ["telegram"], time: { kind: "now" } });
    await runAll();
    const erzhanTexts = t.telegram.outbox.filter((m) => m.chatId === ERZHAN.id).map((m) => m.text);
    expect(erzhanTexts.some((x) => /Одобрено/.test(x))).toBe(true);
    expect(erzhanTexts.some((x) => /Вышла на/.test(x))).toBe(false);
    const mine = (await erzhan.get("/api/notifications")).json.items as { kind: string; telegram: boolean }[];
    expect(mine.find((n) => n.kind === "published")).toMatchObject({ telegram: false });
    expect(mine.find((n) => n.kind === "approved")).toMatchObject({ telegram: true });

    // В сообщении Telegram — ссылка на нужный экран.
    const tg = t.telegram.outbox.filter((m) => m.chatId === ERZHAN.id).map((m) => m.text).find((x) => /Тексты готовы/.test(x))!;
    expect(tg).toMatch(/Карточка Видео: https:\/\/content\.test\/videos\/\d+/);
  });

  it("3. Кнопки ведут на нужный экран; «Нужно действие» гаснет, когда дело сделано; счётчик уменьшается", async () => {
    const id = await newVideo(["telegram"]);
    let list = (await admin.get("/api/notifications")).json;
    const waiting = list.items.find((n: { kind: string }) => n.kind === "approval_waiting");
    expect(waiting.actions).toEqual([{ label: "Открыть Одобрение", to: `/approval/${id}`, tone: "p" }]);
    expect((await admin.get("/api/notifications?filter=need")).json.items.map((n: { id: number }) => n.id)).toEqual([waiting.id]);

    const unread = (await admin.get("/api/me")).json.unreadNotifications as number;
    expect(unread).toBeGreaterThan(0);
    expect((await admin.post(`/api/notifications/${waiting.id}/read`, {})).json.unread).toBe(unread - 1);
    expect((await admin.get("/api/me")).json.unreadNotifications).toBe(unread - 1);
    expect((await admin.get("/api/notifications?filter=unread")).json.items.some((n: { id: number }) => n.id === waiting.id)).toBe(false);

    await admin.post(`/api/videos/${id}/approve`, { platforms: ["telegram"], time: { kind: "now" } });
    list = (await admin.get("/api/notifications")).json;
    expect(list.items.find((n: { id: number }) => n.id === waiting.id)).toMatchObject({ need: false, actions: [{ label: "Карточка Видео", to: `/videos/${id}` }] });
    expect((await admin.get("/api/notifications?filter=need")).json.items).toEqual([]);

    // Оператору не показываем кнопок на экраны Админа.
    await recordChecks(t.ctx, [{ id: "disk", label: "Диск", ok: false, detail: "мало места" }]);
    const e = (await erzhan.get("/api/notifications")).json.items as { actions: { to?: string }[] }[];
    expect(e.flatMap((n) => n.actions).every((a) => !a.to?.startsWith("/approval") && !a.to?.startsWith("/settings"))).toBe(true);

    expect((await admin.post("/api/notifications/read-all", {})).json.unread).toBe(0);
    expect((await admin.get("/api/me")).json.unreadNotifications).toBe(0);
  });

  it("старые Уведомления: ссылка на панель из текста убрана (в ленте есть кнопки)", async () => {
    t.db.prepare("INSERT INTO notifications (person_id, kind, title, body, created_at) VALUES (?, 'texts_error', 'Ошибка текстов', ?, ?)")
      .run(erzhanId, "Видео №1 «Х»: сбой\nНажмите «Повторить» в карточке Видео: https://content.test/videos/1", new Date().toISOString());
    const n = (await erzhan.get("/api/notifications")).json.items[0];
    expect(n.body).toBe("Видео №1 «Х»: сбой");
  });
});
