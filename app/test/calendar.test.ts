// Часть 7 «Слоты и Календарь» (тикет 31): «Ближайший Слот» по занятым Слотам, перенос на следующий день,
// перенос Публикации (в свободный Слот и на другое время) с записью в Журнал, что переносить нельзя, Календарь недели.
// Площадки — FakeAdapter, ИИ — заглушка: наружу ничего не уходит.
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { freeSlotsAhead, localParts, moveProblem, weekStart } from "../src/domain/slots.ts";
import type { Platform } from "../src/domain/types.ts";
import { FakeAdapter } from "../src/platforms/adapter.ts";
import { handleUpdate } from "../src/services/bot.ts";
import { getPerson } from "../src/services/people.ts";
import { publicationsOf, runNextPublication } from "../src/services/publications.ts";
import { runNextTextJob } from "../src/services/texts.ts";
import { createVideo } from "../src/services/videos.ts";
import { Browser, installAdmin, linkIn, makeApp, makeCtx, startPayload, tokenFrom, type T } from "./helpers.ts";

type App = Awaited<ReturnType<typeof makeApp>>;
const ALL: Platform[] = ["telegram", "youtube", "facebook", "instagram", "threads", "tiktok"];
const ERZHAN = { id: 7001, first_name: "Ержан" };
const kz = (s: string) => new Date(`${s}:00+05:00`).toISOString(); // «2026-12-21T19:00» по Казахстану → ISO

describe("правила переноса", () => {
  const now = new Date("2026-12-21T09:00:00Z"); // пн 14:00 по Казахстану
  it("неделя — с понедельника по местному времени", () => {
    expect(new Date(weekStart(new Date("2026-12-27T18:59:00Z"))).toISOString()).toBe("2026-12-20T19:00:00.000Z"); // вс 23:59 → пн 21.12
    expect(new Date(weekStart(new Date("2026-12-27T19:00:00Z"))).toISOString()).toBe("2026-12-27T19:00:00.000Z"); // пн 28.12 00:00
    expect(localParts(new Date(kz("2026-12-22T07:05")))).toEqual({ date: "22.12", time: "07:05", key: "2026-12-22" });
  });
  it("свободные Слоты впереди — без прошедших и занятых", () => {
    const free = freeSlotsAhead(["12:00", "19:00"], [new Date(kz("2026-12-21T19:00"))], now, 1, 5).map((d) => d.toISOString());
    expect(free).toEqual([kz("2026-12-22T12:00"), kz("2026-12-22T19:00")]);
  });
  it("нельзя: прошлое, «прямо сейчас», занятое, дальше года, не ровная минута", () => {
    expect(moveProblem(new Date(now.getTime() - 60_000), [], now)).toMatch(/прошло/);
    expect(moveProblem(new Date(now.getTime() + 30_000), [], now)).toMatch(/прошло/);
    expect(moveProblem(new Date(kz("2026-12-22T12:00")), [new Date(kz("2026-12-22T12:00"))], now)).toMatch(/занято/);
    expect(moveProblem(new Date(now.getTime() + 400 * 86_400_000), [], now)).toMatch(/года/);
    expect(moveProblem(new Date(now.getTime() + 3_600_500), [], now)).toMatch(/минуты/);
    expect(moveProblem(new Date(kz("2026-12-22T15:30")), [], now)).toBeNull();
  });
});

describe("Слоты и Календарь", () => {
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
    const s = (await admin.get("/api/settings")).json.settings;
    s.platforms.instagram.slots = ["12:00", "19:00"];
    s.platforms.youtube.slots = ["18:00"];
    expect((await admin.post("/api/settings", { settings: { platforms: s.platforms } })).status).toBe(200);
  });

  const personId = (login: string) => (t.db.prepare("SELECT id FROM people WHERE login = ?").get(login) as { id: number }).id;
  const newVideo = async (platforms: Platform[], time: any = { kind: "next_slot" }, login = "timur") => {
    const file = path.join(t.dir, `v-${Math.random()}.mp4`);
    fs.writeFileSync(file, "video bytes");
    const id = createVideo(t.ctx, getPerson(t.ctx, personId(login))!, {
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
  const journal = () => (t.db.prepare("SELECT action, summary FROM audit_log WHERE action = 'publication_moved'").all() as { summary: string }[]).map((r) => r.summary);

  it("1. «Ближайший Слот» — ближайший свободный Слот каждой Площадки, и выходит в это время", async () => {
    const id = await newVideo(["instagram", "youtube", "telegram"]);
    expect(pub(id, "instagram").scheduled_at).toBe(kz("2026-12-21T19:00"));
    expect(pub(id, "youtube").scheduled_at).toBe(kz("2026-12-21T18:00"));
    expect(pub(id, "telegram").scheduled_at).toBe("2026-12-21T09:00:00.000Z"); // нет Слотов — сразу
    await runAll();
    expect(pub(id, "telegram").status).toBe("published");
    expect(pub(id, "youtube").status).toBe("scheduled");
    t.advance(4 * 3600_000); // 18:00
    await runAll();
    expect(pub(id, "youtube").status).toBe("published");
    expect(pub(id, "instagram").status).toBe("scheduled");
    t.advance(3600_000); // 19:00
    await runAll();
    expect(pub(id, "instagram").status).toBe("published");
  });

  it("2. Слоты дня заняты — уходит на следующий день; ориентир Одобрения тоже их пропускает", async () => {
    const a = await newVideo(["instagram"]);
    const b = await newVideo(["instagram"]);
    const c = await newVideo(["instagram"]);
    expect([a, b, c].map((id) => pub(id, "instagram").scheduled_at)).toEqual([kz("2026-12-21T19:00"), kz("2026-12-22T12:00"), kz("2026-12-22T19:00")]);
    const y1 = await newVideo(["youtube"]);
    const y2 = await newVideo(["youtube"]);
    expect(pub(y2, "youtube").scheduled_at).toBe(kz("2026-12-22T18:00"));
    expect(pub(y1, "youtube").scheduled_at).toBe(kz("2026-12-21T18:00"));
    const { exitPreview } = await import("../src/services/approval.ts");
    expect(exitPreview(t.ctx, { platforms: ["instagram"], time: { kind: "next_slot" } } as any)).toEqual({ instagram: "23.12 12:00" });
  });

  it("3. Перенос в свободный Слот и на другое время — пишется в Журнал; старое время больше не выпускает", async () => {
    const id = await newVideo(["instagram"]);
    const p = pub(id, "instagram");
    const opts = (await admin.get(`/api/publications/${p.id}/move`)).json;
    expect(opts).toMatchObject({ platformName: "Instagram", canMove: true });
    expect(opts.slots.slice(0, 3).map((s: any) => s.at)).toEqual([kz("2026-12-22T12:00"), kz("2026-12-22T19:00"), kz("2026-12-23T12:00")]);

    let r = await admin.post(`/api/publications/${p.id}/move`, { at: kz("2026-12-22T12:00") });
    expect(r.status).toBe(200);
    expect(pub(id, "instagram").scheduled_at).toBe(kz("2026-12-22T12:00"));
    const title = (t.db.prepare("SELECT title FROM videos WHERE id = ?").get(id) as { title: string }).title;
    expect(journal()).toEqual([`Видео №${id} «${title}», Instagram: перенесена с 21.12 19:00 на 22.12 12:00`]);

    t.advance(5 * 3600_000); // 19:00 — старое время
    await runAll();
    expect(pub(id, "instagram").status).toBe("scheduled");
    expect(fakes.instagram.calls).toHaveLength(0);

    r = await admin.post(`/api/publications/${p.id}/move`, { at: kz("2026-12-22T15:30") }); // не Слот — другое время
    expect(r.status).toBe(200);
    expect(journal()).toHaveLength(2);
    t.advance(20 * 3600_000 + 30 * 60_000); // 22.12 15:30
    await runAll();
    expect(pub(id, "instagram").status).toBe("published");
  });

  it("перенос нельзя: занятый Слот, прошлое и «сейчас», вышедшие и с ошибкой", async () => {
    const a = await newVideo(["instagram"]);
    const b = await newVideo(["instagram"]);
    const pa = pub(a, "instagram");
    let r = await admin.post(`/api/publications/${pa.id}/move`, { at: pub(b, "instagram").scheduled_at });
    expect([r.status, r.json.message]).toEqual([400, "Это время уже занято другой Публикацией этой Площадки"]);
    r = await admin.post(`/api/publications/${pa.id}/move`, { at: new Date(Date.parse("2026-12-21T09:00:00Z") + 30_000).toISOString() });
    expect(r.status).toBe(400);
    r = await admin.post(`/api/publications/${pa.id}/move`, { at: "завтра" });
    expect(r.status).toBe(400);

    const now = await newVideo(["telegram", "facebook"], { kind: "now" });
    fakes.facebook.script = Array(4).fill({ ok: false, error: "Video processing failed" });
    await runAll();
    for (let i = 0; i < 3; i++) {
      t.advance(10 * 60_000);
      await runAll();
    }
    expect(pub(now, "telegram").status).toBe("published");
    expect(pub(now, "facebook").status).toBe("error");
    r = await admin.post(`/api/publications/${pub(now, "telegram").id}/move`, { at: kz("2026-12-24T12:00") });
    expect([r.status, r.json.message]).toEqual([400, "Публикация уже вышла — переносить нечего"]);
    r = await admin.post(`/api/publications/${pub(now, "facebook").id}/move`, { at: kz("2026-12-24T12:00") });
    expect(r.json.message).toMatch(/в Ошибке/);
    expect(journal()).toEqual([]);
    const card = (await admin.get(`/api/videos/${now}`)).json;
    expect(card.publications.telegram.can.move).toBe(false);
    expect(card.publications.facebook.can.move).toBe(false);
    expect((await admin.get(`/api/videos/${a}`)).json.publications.instagram.can.move).toBe(true);
  });

  it("Календарь недели: Публикации по дням, свободные Слоты, цифры, листание недель", async () => {
    const id = await newVideo(["instagram", "youtube"]);
    const now = await newVideo(["telegram"], { kind: "now" });
    await runAll();
    const c = (await admin.get("/api/calendar")).json;
    expect(c.week).toBe("2026-12-21");
    expect(c.days.map((d: any) => d.date)).toEqual(["21.12", "22.12", "23.12", "24.12", "25.12", "26.12", "27.12"]);
    expect(c.days[0]).toMatchObject({ weekday: "Пн", today: true });
    const ig = c.items.find((i: any) => i.platform === "instagram");
    expect(ig).toMatchObject({ videoId: id, day: 0, time: "19:00", kind: "pl", canMove: true });
    expect(c.items.find((i: any) => i.videoId === now)).toMatchObject({ platform: "telegram", kind: "ok", label: "вышла", canMove: false });
    // Instagram: 14 Слотов на неделе, 12:00 сегодня прошёл, 19:00 занят → 12 свободных; YouTube: 7, 18:00 занят → 6
    expect(c.free.filter((f: any) => f.platform === "instagram")).toHaveLength(12);
    expect(c.free.filter((f: any) => f.platform === "youtube")).toHaveLength(6);
    expect(c.stats).toMatchObject({ scheduled: 2, freeSlots: 18, totalSlots: 21, publishedToday: 1, awaiting: 0 });
    expect(c.nextWeek).toBe("2026-12-28");
    const next = (await admin.get(`/api/calendar?week=${c.nextWeek}`)).json;
    expect(next.days[0].date).toBe("28.12");
    expect(next.items).toEqual([]);
    expect(next.free).toHaveLength(21);
  });

  it("Оператор «после Одобрения»: ждущее Видео — ориентиром, после Одобрения переносит только Админ; чужое — «занято»", async () => {
    const inv = await admin.post("/api/invitations", { role: "operator" });
    await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, `/start ${startPayload(inv.json.link)}`));
    const erzhan = new Browser(app);
    await erzhan.post("/api/auth/create-login", { token: tokenFrom(linkIn(t.telegram.lastTo(ERZHAN.id)!.text)!), login: "erzhan", password: "пароль-оператора-1" });
    const mine = await newVideo(["instagram"], { kind: "next_slot" }, "erzhan");
    const adminVideo = await newVideo(["instagram"]); // Админ занимает 21.12 19:00

    let c = (await admin.get("/api/calendar")).json;
    expect(c.stats.awaiting).toBe(1);
    expect(c.items.find((i: any) => i.videoId === mine)).toMatchObject({ id: null, kind: "wt", label: "ждёт", time: "12:00", day: 1, canMove: false });

    const v = (await admin.get(`/api/videos/${mine}`)).json;
    expect((await admin.post(`/api/videos/${mine}/approve`, { platforms: ["instagram"], time: { kind: "next_slot" }, ...v.approval?.proposal })).status).toBe(200);
    const p = pub(mine, "instagram");
    expect(p.scheduled_at).toBe(kz("2026-12-22T12:00"));

    c = (await erzhan.get("/api/calendar")).json;
    expect(c.items.find((i: any) => i.videoId === mine)).toMatchObject({ kind: "pl", canMove: false });
    expect(c.items.find((i: any) => i.at === kz("2026-12-21T19:00"))).toMatchObject({ id: null, videoId: null, title: "занято" });
    expect((await erzhan.post(`/api/publications/${p.id}/move`, { at: kz("2026-12-23T12:00") })).status).toBe(403);
    expect((await erzhan.post(`/api/publications/${pub(adminVideo, "instagram").id}/move`, { at: kz("2026-12-23T12:00") })).status).toBe(404);
    expect((await admin.post(`/api/publications/${p.id}/move`, { at: kz("2026-12-23T12:00") })).status).toBe(200);
  });
});
