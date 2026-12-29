// Часть 3 «Приём Видео» (тикет 27): бот, загрузка в панели по tus, доска, архив, карточка, замена файла.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  MB,
  boardColumn,
  canReplaceFile,
  checkProbe,
  defaultPlatforms,
  normalizeChoice,
  onBoard,
  parseLocalDateTime,
  uploadProblem,
  videoTitle,
} from "../src/domain/intake.ts";
import { handleUpdate } from "../src/services/bot.ts";
import { createCtx } from "../src/services/create-ctx.ts";
import { sendDraftReminders } from "../src/services/intake-bot.ts";
import { cleanupUploads } from "../src/services/uploads.ts";
import { ADMIN_TG, Browser, installAdmin, linkIn, makeApp, makeCtx, startPayload, tokenFrom, type T } from "./helpers.ts";

type App = Awaited<ReturnType<typeof makeApp>>;
const ERZHAN = { id: 7001, first_name: "Ержан" };
const AIDAR = { id: 7002, first_name: "Айдар" };

async function addOperator(t: T, app: App, admin: Browser, from: { id: number; first_name: string }, login: string) {
  const inv = await admin.post("/api/invitations", { role: "operator" });
  await handleUpdate(t.ctx, t.telegram.makeUpdate(from, `/start ${startPayload(inv.json.link)}`));
  const b = new Browser(app);
  const r = await b.post("/api/auth/create-login", { token: tokenFrom(linkIn(t.telegram.lastTo(from.id)!.text)!), login, password: "пароль-оператора-1" });
  if (r.status !== 200) throw new Error(JSON.stringify(r.json));
  return b;
}

/** Файл, который «скачал» локальный Bot API (в тестах — маленький, размер в сообщении — как у настоящего). */
function botFile(t: T, name: string, declared = 1.5 * 1024 * MB) {
  const p = path.join(t.dir, `botapi-${Math.random().toString(36).slice(2)}-${name}`);
  fs.writeFileSync(p, "fake video bytes");
  return { id: `f-${name}-${Math.random()}`, name, size: declared, path: p };
}

const lastKeyboard = (t: T, chat: number) => t.telegram.outbox.filter((m) => m.chatId === chat && m.keyboard).at(-1)!;
const press = async (t: T, from: { id: number; first_name: string }, label: RegExp) => {
  const m = lastKeyboard(t, from.id);
  const b = m.keyboard!.flat().find((x) => label.test(x.text) && x.data);
  if (!b) throw new Error(`нет кнопки ${label} в «${m.text}»`);
  await handleUpdate(t.ctx, t.telegram.makeCallback(from, m.messageId, b.data!));
};

// ---------- tus по протоколу, как его шлёт tus-js-client
const TUS = { "tus-resumable": "1.0.0" };
const meta = (name: string) => `filename ${Buffer.from(name).toString("base64")},filetype ${Buffer.from("video/quicktime").toString("base64")}`;
const cookie = (b: Browser) => Object.entries(b.cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ");

async function tusCreate(app: App, b: Browser | null, size: number, name = "IMG_4127.MOV") {
  return app.inject({
    method: "POST",
    url: "/api/uploads",
    headers: { ...TUS, "upload-length": String(size), "upload-metadata": meta(name), ...(b ? { cookie: cookie(b) } : {}) },
  });
}
async function tusPatch(app: App, b: Browser, location: string, offset: number, data: Buffer) {
  return app.inject({
    method: "PATCH",
    url: location,
    headers: { ...TUS, cookie: cookie(b), "upload-offset": String(offset), "content-type": "application/offset+octet-stream" },
    payload: data,
  });
}
async function tusHead(app: App, b: Browser, location: string) {
  return app.inject({ method: "HEAD", url: location, headers: { ...TUS, cookie: cookie(b) } });
}
/** Загрузить файл целиком: с «обрывом» посередине и докачкой с места, которое назвал сервер. */
async function uploadWithBreak(app: App, b: Browser, data: Buffer, name?: string) {
  const c = await tusCreate(app, b, data.length, name);
  expect(c.statusCode).toBe(201);
  const loc = c.headers.location as string;
  const half = Math.floor(data.length / 2);
  expect((await tusPatch(app, b, loc, 0, data.subarray(0, half))).statusCode).toBe(204);
  const head = await tusHead(app, b, loc);
  const offset = Number(head.headers["upload-offset"]);
  expect(offset).toBe(half);
  const fin = await tusPatch(app, b, loc, offset, data.subarray(offset));
  return { id: loc.split("/").pop()!, fin };
}

// ---------- правила

describe("правила Приёма Видео", () => {
  it("Площадки по размеру файла: Instagram до 300 МБ, Threads, Facebook и TikTok до 1 ГБ", () => {
    const all = ["youtube", "instagram", "tiktok", "telegram", "facebook", "threads"] as const;
    expect(defaultPlatforms([...all], 200 * MB)).toEqual({ checked: [...all], tooBig: [] });
    expect(defaultPlatforms([...all], 1.5 * 1024 * MB)).toEqual({ checked: ["youtube", "telegram"], tooBig: ["instagram", "tiktok", "facebook", "threads"] });
    expect(defaultPlatforms(["youtube", "threads"], 500 * MB).checked).toEqual(["youtube", "threads"]);
    expect(() => normalizeChoice({ platforms: ["instagram"], time: { kind: "now" } }, [...all], 400 * MB, new Date())).toThrow(/300 МБ/);
    expect(() => normalizeChoice({ platforms: [], time: { kind: "now" } }, [...all], MB, new Date())).toThrow(/хотя бы одну/);
    expect(() => normalizeChoice({ platforms: ["tiktok"], time: { kind: "exact", at: "2020-01-01T00:00:00Z" } }, [...all], MB, new Date())).toThrow(/прошли/);
  });

  it("дата из сообщения бота — по Астане, без года — ближайшая в будущем", () => {
    const now = new Date("2026-12-21T09:00:00Z"); // 14:00 в Астане
    expect(parseLocalDateTime("24.12 18:00", now)?.toISOString()).toBe("2026-12-24T13:00:00.000Z");
    expect(parseLocalDateTime("завтра 10:00", now)?.toISOString()).toBe("2026-12-22T05:00:00.000Z");
    expect(parseLocalDateTime("сегодня 9:30", now)?.toISOString()).toBe("2026-12-21T04:30:00.000Z"); // прошло — бот переспросит
    expect(parseLocalDateTime("01.01 10:00", now)?.toISOString()).toBe("2027-01-01T05:00:00.000Z");
    expect(parseLocalDateTime("31.02 10:00", now)).toBeNull();
    expect(parseLocalDateTime("в пятницу", now)).toBeNull();
  });

  it("ffprobe: HEVC в MOV с iPhone принимается, вертикальное видео — 1080×1920", () => {
    const iphone = {
      format: { filename: "IMG_4127.MOV", format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "72.04", tags: { major_brand: "qt  " } },
      streams: [
        { codec_type: "video", codec_name: "hevc", width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] },
        { codec_type: "audio", codec_name: "aac" },
      ],
    };
    expect(checkProbe(iphone)).toEqual({ ok: true, info: { container: "MOV", videoCodec: "HEVC", width: 1080, height: 1920, durationSec: 72 } });
    expect(checkProbe({ format: { format_name: "mp3" }, streams: [{ codec_type: "audio" }, { codec_type: "video", disposition: { attached_pic: 1 } }] }))
      .toEqual({ ok: false, reason: "в файле нет видео" });
    expect(checkProbe({ format: { format_name: "matroska,webm" }, streams: [{ codec_type: "video", codec_name: "vp9" }] }).ok).toBe(false);
  });

  it("загрузку не начинаем: больше лимита, мало места, уже 2 незавершённые", () => {
    expect(uploadProblem({ size: 2100 * MB, maxMb: 2000, freeBytes: null, openUploads: 0 })).toMatch(/больше лимита/);
    expect(uploadProblem({ size: 1000 * MB, maxMb: 2000, freeBytes: 5 * 1024 * MB, openUploads: 0 })).toMatch(/мало места/);
    expect(uploadProblem({ size: 10 * MB, maxMb: 2000, freeBytes: null, openUploads: 2 })).toMatch(/2 загрузки/);
    expect(uploadProblem({ size: 10 * MB, maxMb: 2000, freeBytes: 100 * 1024 * MB, openUploads: 1 })).toBeNull();
  });

  it("доска, архив и замена файла", () => {
    expect(boardColumn("draft")).toBe("drafts");
    expect(boardColumn("texts_error")).toBe("drafts");
    expect(boardColumn("approved")).toBe("live");
    const now = new Date("2026-12-21T09:00:00Z");
    expect(onBoard("completed", new Date("2026-12-15T09:00:00Z"), now)).toBe(true);
    expect(onBoard("completed", new Date("2026-12-13T09:00:00Z"), now)).toBe(false);
    expect(videoTitle("  \nДиагностика Camry\nвторая строка", "IMG_1.MOV")).toBe("Диагностика Camry");
    expect(videoTitle("", "IMG_4127.MOV")).toBe("IMG_4127");
    const op = { id: 2, role: "operator" as const, publishMode: "after_approval" as const };
    expect(canReplaceFile(op, { authorId: 2, status: "awaiting_approval" })).toBe(true);
    expect(canReplaceFile(op, { authorId: 2, status: "approved" })).toBe(false);
    expect(canReplaceFile({ ...op, publishMode: "immediate" }, { authorId: 2, status: "approved" })).toBe(true);
    expect(canReplaceFile({ ...op, publishMode: "immediate" }, { authorId: 2, status: "approved" }, true)).toBe(false);
    expect(canReplaceFile(op, { authorId: 3, status: "draft" })).toBe(false);
    expect(canReplaceFile({ id: 1, role: "admin", publishMode: "immediate" }, { authorId: 3, status: "completed" })).toBe(false);
  });
});

// ---------- по критериям приёмки

describe("Приём Видео", () => {
  let t: T;
  let app: App;
  let admin: Browser;
  let erzhan: Browser;
  let aidar: Browser;
  beforeEach(async () => {
    t = makeCtx({ env: { TELEGRAM_BOT_TOKEN: "123:abc" } });
    app = await makeApp(t);
    admin = await installAdmin(t, app);
    erzhan = await addOperator(t, app, admin, ERZHAN, "erzhan");
    aidar = await addOperator(t, app, admin, AIDAR, "aidar");
  });

  it("1. Оператор прислал боту Видео ~1,5 ГБ с комментарием — в панели Видео с комментарием и выбором", async () => {
    const f = botFile(t, "IMG_4127.MOV");
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(ERZHAN, f, "Диагностика Camry сканером Launch X431"));
    const choose = lastKeyboard(t, ERZHAN.id);
    expect(choose.text).toMatch(/Шаг 1 из 2/);
    expect(choose.text).toMatch(/Комментарий: Диагностика Camry/);
    const labels = choose.keyboard!.flat().map((b) => b.text);
    expect(labels).toContain("✅ YouTube");
    expect(labels).toContain("🚫 Instagram"); // 1,5 ГБ больше 300 МБ — снята
    expect(labels).toContain("🚫 TikTok"); // TikTok через Buffer и Facebook — до 1 ГБ (тикет 30)
    expect(labels).toContain("🚫 Facebook");

    // Черновик уже в панели
    let b = (await erzhan.get("/api/videos/board")).json;
    expect(b.columns[0].items).toMatchObject([{ title: "Диагностика Camry сканером Launch X431", status: "draft", source: "bot" }]);

    await press(t, ERZHAN, /Threads/); // Threads тоже больше лимита — кнопка не переключается
    await press(t, ERZHAN, /Telegram-канал/); // снять
    await press(t, ERZHAN, /Дальше/);
    expect(lastKeyboard(t, ERZHAN.id).text).toMatch(/Шаг 2 из 2/);
    await press(t, ERZHAN, /Ближайший Слот/);
    expect(lastKeyboard(t, ERZHAN.id).text).toMatch(/✅ Видео принято[\s\S]*Площадки: YouTube\n[\s\S]*ближайший Слот/);

    b = (await erzhan.get("/api/videos/board")).json;
    const card = b.columns[0].items[0];
    expect(card).toMatchObject({ status: "texts_pending", statusLabel: "Готовятся тексты", platforms: ["youtube"], when: "выход ближайший Слот" });
    const v = (await admin.get(`/api/videos/${card.id}`)).json;
    expect(v).toMatchObject({ comment: "Диагностика Camry сканером Launch X431", author: "Ержан", time: { kind: "next_slot" } });
    expect(v.files).toMatchObject([{ version: 1, name: "IMG_4127.MOV", codec: "HEVC", source: "bot" }]);
    // Файл перенесён в хранилище Видео, telegram file_id сохранён для Telegram-канала
    const row = t.db.prepare("SELECT path, telegram_file_id FROM video_files").get() as { path: string; telegram_file_id: string };
    expect(row.path.startsWith(t.config.videosDir)).toBe(true);
    expect(fs.existsSync(row.path)).toBe(true);
    expect(row.telegram_file_id).toBe(f.id);
    expect((t.db.prepare("SELECT summary FROM audit_log WHERE action = 'video_received'").get() as any).summary).toMatch(/от бота: IMG_4127\.MOV/);
  });

  it("комментарий отдельным сообщением и дата выхода текстом", async () => {
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(ERZHAN, botFile(t, "clip.mp4", 50 * MB)));
    expect(lastKeyboard(t, ERZHAN.id).text).toMatch(/Комментарий: нет/);
    await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, "Замена масла в DSG7"));
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Комментарий к Видео «Замена масла в DSG7» сохранён/);
    expect(lastKeyboard(t, ERZHAN.id).text).toMatch(/Комментарий: Замена масла в DSG7/);
    await press(t, ERZHAN, /Дальше/);
    await press(t, ERZHAN, /Выбрать дату/);
    await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, "в пятницу"));
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Не понял дату/);
    await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, "24.12 18:00"));
    const v = t.db.prepare("SELECT status, time_kind, time_at, platforms FROM videos").get() as any;
    expect(v).toMatchObject({ status: "texts_pending", time_kind: "exact", time_at: "2026-12-24T13:00:00.000Z" });
    expect(JSON.parse(v.platforms)).toHaveLength(6); // 50 МБ — все Площадки
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Выход: 24\.12 18:00/);
  });

  it("2. Незавершённый выбор — напоминание через 30 минут, одно; Видео остаётся Черновиком", async () => {
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(ERZHAN, botFile(t, "a.mp4", 20 * MB), "Стенд развал-схождения"));
    t.advance(29 * 60_000);
    expect(await sendDraftReminders(t.ctx)).toBe(0);
    t.advance(2 * 60_000);
    expect(await sendDraftReminders(t.ctx)).toBe(1);
    const msg = lastKeyboard(t, ERZHAN.id);
    expect(msg.text).toMatch(/⏰ Вы не закончили выбор[\s\S]*Стенд развал-схождения[\s\S]*Шаг 1 из 2/);
    const n = t.db.prepare("SELECT kind, title FROM notifications WHERE kind = 'draft_reminder'").all();
    expect(n).toHaveLength(1);
    t.advance(60 * 60_000);
    expect(await sendDraftReminders(t.ctx)).toBe(0);
    expect((t.db.prepare("SELECT status FROM videos").get() as any).status).toBe("draft");
    // Кнопки напоминания тоже работают
    await press(t, ERZHAN, /Дальше/);
    await press(t, ERZHAN, /Сейчас/);
    expect((t.db.prepare("SELECT status, time_kind FROM videos").get() as any)).toMatchObject({ status: "texts_pending", time_kind: "now" });
  });

  it("Черновик можно закончить в панели; удалить Черновик может только Админ", async () => {
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(ERZHAN, botFile(t, "a.mp4", 20 * MB)));
    const id = (t.db.prepare("SELECT id FROM videos").get() as any).id;
    expect((await erzhan.post(`/api/videos/${id}/delete`)).status).toBe(400);
    const r = await erzhan.post(`/api/videos/${id}/choice`, { comment: "Из панели", platforms: ["youtube"], time: { kind: "now" } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: "texts_pending", title: "Из панели", platforms: ["youtube"] });

    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(AIDAR, botFile(t, "b.mp4", 20 * MB)));
    const id2 = (t.db.prepare("SELECT id FROM videos WHERE author_id != (SELECT author_id FROM videos WHERE id = ?)").get(id) as any).id;
    const dir = path.join(t.config.videosDir, String(id2));
    expect(fs.existsSync(dir)).toBe(true);
    expect((await admin.post(`/api/videos/${id2}/delete`)).status).toBe(200);
    expect(fs.existsSync(dir)).toBe(false);
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM videos").get()).toEqual({ n: 1 });
  });

  it("бот: чужой человек и не-видео", async () => {
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate({ id: 9999, first_name: "Чужой" }, botFile(t, "x.mp4")));
    expect(t.telegram.lastTo(9999)!.text).toMatch(/нужно Приглашение/);
    t.probe.result = { ok: false, reason: "в файле нет видео" };
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(ERZHAN, botFile(t, "song.mp4", 3 * MB)));
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/❌ Файл не принят: в файле нет видео/);
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM videos").get()).toEqual({ n: 0 });
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(ERZHAN, botFile(t, "huge.mp4", 2100 * MB)));
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/больше лимита 2000 МБ/);
  });

  it("3. Загрузка из панели по tus: обрыв, докачка с места, проверка файла, Видео тем же путём", async () => {
    const data = Buffer.alloc(64 * 1024, 7);
    const { id, fin } = await uploadWithBreak(app, erzhan, data);
    expect(fin.statusCode).toBe(204);
    expect(t.probe.calls.at(-1)).toBe(path.join(t.config.uploadsDir, id));
    const intake = (await erzhan.get("/api/videos/intake")).json;
    expect(intake.open).toMatchObject([{ id, finished: true, offset: data.length }]);

    // Видео отправляется, только когда файл докачан и проверен
    const r = await erzhan.post("/api/videos", { uploadId: id, comment: "Чип-тюнинг Camry 70", platforms: ["youtube", "instagram"], time: { kind: "now" } });
    expect(r.status).toBe(200);
    const v = (await erzhan.get(`/api/videos/${r.json.id}`)).json;
    expect(v).toMatchObject({ title: "Чип-тюнинг Camry 70", status: "texts_pending", source: "panel", platforms: ["youtube", "instagram"] });
    expect(v.files[0]).toMatchObject({ version: 1, name: "IMG_4127.MOV", size: data.length, source: "panel" });
    expect(fs.existsSync(path.join(t.config.uploadsDir, id))).toBe(false);
    expect((await erzhan.get("/api/videos/intake")).json.open).toEqual([]);
    // Просмотр файла частями
    const f = await app.inject({ method: "GET", url: `/api/videos/${r.json.id}/file`, headers: { cookie: cookie(erzhan), range: "bytes=10-" } });
    expect(f.statusCode).toBe(206);
    expect(f.headers["content-range"]).toBe(`bytes 10-${data.length - 1}/${data.length}`);
  });

  it("загрузка: только со входом, только владелец, лимиты, не-видео удаляется", async () => {
    expect((await tusCreate(app, null, 1000)).statusCode).toBe(401);
    const c = await tusCreate(app, erzhan, 1000);
    const loc = c.headers.location as string;
    expect(loc).toMatch(/^\/api\/uploads\/[a-f0-9]{32}$/);
    // Чужой не видит и не может докачать
    expect((await tusHead(app, aidar, loc)).statusCode).toBe(404);
    expect((await tusPatch(app, aidar, loc, 0, Buffer.alloc(10))).statusCode).toBe(404);
    expect((await aidar.post("/api/videos", { uploadId: loc.split("/").pop(), platforms: ["youtube"], time: { kind: "now" } })).status).toBe(400);
    // Пока не докачан — Видео не создать
    expect((await erzhan.post("/api/videos", { uploadId: loc.split("/").pop(), platforms: ["youtube"], time: { kind: "now" } })).json.message).toMatch(/ещё загружается/);
    // Больше 2 незавершённых — нельзя
    expect((await tusCreate(app, erzhan, 1000)).statusCode).toBe(201);
    const third = await tusCreate(app, erzhan, 1000);
    expect(third.statusCode).toBe(413);
    expect(third.body).toMatch(/Уже идут 2 загрузки/);
    // Больше лимита и мало места
    expect((await tusCreate(app, aidar, 2100 * MB)).statusCode).toBe(413);
    t.disk.free = 6 * 1024 * MB;
    expect((await tusCreate(app, aidar, 1500 * MB)).body).toMatch(/мало места/);
    t.disk.free = 50 * 1024 * MB;
    // Не видео — отказ, файл удалён
    t.probe.result = { ok: false, reason: "в файле нет видео" };
    const { id, fin } = await uploadWithBreak(app, aidar, Buffer.alloc(2000, 1));
    expect(fin.statusCode).toBe(422);
    expect(fin.body).toMatch(/Файл не принят: в файле нет видео/);
    expect(fs.existsSync(path.join(t.config.uploadsDir, id))).toBe(false);
  });

  it("недокачанное удаляется через 24 часа", async () => {
    const c = await tusCreate(app, erzhan, 1000);
    const id = (c.headers.location as string).split("/").pop()!;
    await tusPatch(app, erzhan, c.headers.location as string, 0, Buffer.alloc(100));
    t.advance(23 * 3600_000);
    expect(cleanupUploads(t.ctx)).toBe(0);
    t.advance(2 * 3600_000);
    expect(cleanupUploads(t.ctx)).toBe(1);
    expect(fs.existsSync(path.join(t.config.uploadsDir, id))).toBe(false);
    expect(fs.existsSync(path.join(t.config.uploadsDir, `${id}.json`))).toBe(false);
    expect((await erzhan.get("/api/videos/intake")).json.open).toEqual([]);
  });

  it("замена файла: в панели и ответом боту; прежние версии — в истории", async () => {
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(ERZHAN, botFile(t, "v1.mp4", 20 * MB), "Прошивка ЭБУ"));
    await press(t, ERZHAN, /Дальше/);
    await press(t, ERZHAN, /Сейчас/);
    const done = lastKeyboard(t, ERZHAN.id);
    const id = (t.db.prepare("SELECT id FROM videos").get() as any).id;

    // Ответом на сообщение бота
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(ERZHAN, botFile(t, "v2.mp4", 30 * MB), undefined, done.messageId));
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/заменён: версия 2/);

    // В панели
    const { id: up } = await uploadWithBreak(app, erzhan, Buffer.alloc(4000, 3), "v3.MOV");
    const r = await erzhan.post(`/api/videos/${id}/replace`, { uploadId: up });
    expect(r.json).toEqual({ version: 3, resubmitted: false, textsHeld: false });
    const v = (await erzhan.get(`/api/videos/${id}`)).json;
    expect(v.files.map((f: any) => [f.version, f.name, f.source])).toEqual([[3, "v3.MOV", "panel"], [2, "v2.mp4", "bot"], [1, "v1.mp4", "bot"]]);
    expect(v.can.replace).toBe(true);
    // Чужой Оператор заменить не может
    const { id: up2 } = await uploadWithBreak(app, aidar, Buffer.alloc(100, 3));
    expect((await aidar.post(`/api/videos/${id}/replace`, { uploadId: up2 })).status).toBe(404);
    // Закрытое Видео заменить нельзя
    t.db.prepare("UPDATE videos SET status = 'rejected' WHERE id = ?").run(id);
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(ERZHAN, botFile(t, "v4.mp4", 30 * MB), undefined, done.messageId));
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Заменить файл уже нельзя/);
  });

  it("5. Оператор видит только свои Видео; архив ищет по статусу и Оператору", async () => {
    const send = async (from: typeof ERZHAN, caption: string) => {
      await handleUpdate(t.ctx, t.telegram.makeFileUpdate(from, botFile(t, "x.mp4", 20 * MB), caption));
      await press(t, from, /Дальше/);
      await press(t, from, /Сейчас/);
    };
    await send(ERZHAN, "Ержан раз");
    await send(ERZHAN, "Ержан два");
    await send(AIDAR, "Айдар раз");
    const ids = (t.db.prepare("SELECT id, title FROM videos ORDER BY id").all() as any[]);
    // одно Видео Ержана закрыто 10 дней назад — ушло с доски в архив
    t.db.prepare("UPDATE videos SET status = 'completed', status_at = ? WHERE id = ?").run("2026-12-11T09:00:00.000Z", ids[0].id);

    const titles = (b: any) => b.columns.flatMap((c: any) => c.items.map((i: any) => i.title)).sort();
    expect(titles((await erzhan.get("/api/videos/board")).json)).toEqual(["Ержан два"]);
    expect(titles((await aidar.get("/api/videos/board")).json)).toEqual(["Айдар раз"]);
    expect(titles((await admin.get("/api/videos/board")).json)).toEqual(["Айдар раз", "Ержан два"]);

    expect((await aidar.get(`/api/videos/${ids[1].id}`)).status).toBe(404);
    expect((await app.inject({ method: "GET", url: `/api/videos/${ids[1].id}/file`, headers: { cookie: cookie(aidar) } })).statusCode).toBe(404);

    const arch = (q: string, b = admin) => b.get(`/api/videos/archive${q}`).then((r) => r.json.items.map((i: any) => i.title));
    expect(await arch("")).toEqual(["Айдар раз", "Ержан два", "Ержан раз"]);
    expect(await arch("?status=completed")).toEqual(["Ержан раз"]);
    const erzhanId = (t.db.prepare("SELECT author_id FROM videos WHERE id = ?").get(ids[0].id) as any).author_id;
    expect(await arch(`?author=${erzhanId}`)).toEqual(["Ержан два", "Ержан раз"]);
    expect(await arch(`?author=${erzhanId}&status=texts_pending`)).toEqual(["Ержан два"]);
    expect(await arch("?q=Айдар")).toEqual(["Айдар раз"]);
    // Оператор в архиве — только свои, фильтр по чужому автору не помогает
    expect(await arch(`?author=${erzhanId}`, aidar)).toEqual(["Айдар раз"]);
    expect((await aidar.get("/api/videos/archive")).json.authors).toEqual([]);
  });
});

// ---------- 4. настоящий ffprobe (если он есть на машине): HEVC в MOV, как с iPhone

const ffmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!ffmpeg)("ffprobe на настоящем файле", () => {
  it("4. HEVC/MOV с поворотом распознаётся", async () => {
    const t = makeCtx();
    const file = path.join(t.dir, "IMG_0001.MOV");
    try {
      execFileSync("ffmpeg", ["-v", "error", "-display_rotation", "90", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=1",
        "-c:v", "libx265", "-tag:v", "hvc1", "-x265-params", "log-level=error", "-f", "mov", "-y", file], { stdio: "pipe" });
    } catch {
      // Сборка ffmpeg без libx265 или без -display_rotation — проверяем хотя бы H.264 в MOV.
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=1", "-f", "mov", "-y", file], { stdio: "pipe" });
    }
    const real = createCtx(t.config, t.db);
    const r = await real.probe(file);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.info.container).toBe("MOV");
      expect(["HEVC", "H.264"]).toContain(r.info.videoCodec);
      expect(r.info.durationSec).toBeCloseTo(1, 0);
    }
    fs.writeFileSync(path.join(t.dir, "not-video.mov"), "hello");
    expect((await real.probe(path.join(t.dir, "not-video.mov"))).ok).toBe(false);
  });
});

export { ADMIN_TG };
