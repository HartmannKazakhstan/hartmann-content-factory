// Превью Видео (тикет 44): кадр текущей версии на доске, в архиве и в очереди Одобрения; права — как у файла;
// при замене файла — новый кадр; Видео, загруженные раньше, получают кадр от работника или при первом запросе.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db/index.ts";
import { handleUpdate } from "../src/services/bot.ts";
import { createCtx } from "../src/services/create-ctx.ts";
import { getPerson } from "../src/services/people.ts";
import { frameAt, makeMissingThumbs, thumbPath } from "../src/services/thumbs.ts";
import { createVideo, currentFile, replaceFile } from "../src/services/videos.ts";
import { Browser, installAdmin, linkIn, makeApp, makeCtx, startPayload, tokenFrom, type T } from "./helpers.ts";

type App = Awaited<ReturnType<typeof makeApp>>;

describe("превью Видео", () => {
  let t: T;
  let app: App;
  let admin: Browser;
  const ops: Record<string, { b: Browser; id: number }> = {};

  const operator = async (tg: number, name: string, login: string) => {
    const inv = await admin.post("/api/invitations", { role: "operator" });
    await handleUpdate(t.ctx, t.telegram.makeUpdate({ id: tg, first_name: name }, `/start ${startPayload(inv.json.link)}`));
    const b = new Browser(app);
    const r = await b.post("/api/auth/create-login", { token: tokenFrom(linkIn(t.telegram.lastTo(tg)!.text)!), login, password: `пароль-${login}-12345` });
    expect(r.status).toBe(200);
    return { b, id: (t.db.prepare("SELECT id FROM people WHERE login = ?").get(login) as { id: number }).id };
  };

  beforeEach(async () => {
    t = makeCtx({ env: { TELEGRAM_BOT_TOKEN: "123:abc" } });
    app = await makeApp(t);
    admin = await installAdmin(t, app);
    ops.erzhan = await operator(7001, "Ержан", "erzhan");
    ops.aidar = await operator(7002, "Айдар", "aidar");
  });

  const newFile = (name: string, probe = { width: 1080, height: 1920, durationSec: 48 }) => {
    const file = path.join(t.dir, `${Math.random()}-${name}`);
    fs.writeFileSync(file, "video");
    return { path: file, name, size: 1000, probe: { container: "MOV", videoCodec: "HEVC", ...probe } };
  };
  const newVideo = (title: string) =>
    createVideo(t.ctx, getPerson(t.ctx, ops.erzhan!.id)!, {
      source: "panel",
      comment: title,
      file: newFile("IMG_1.MOV"),
      choice: { platforms: ["youtube"], time: { kind: "now" } },
    }).id;
  const thumb = (b: Browser, id: number, v?: number) =>
    app.inject({
      method: "GET",
      url: `/api/videos/${id}/thumb${v ? `?v=${v}` : ""}`,
      headers: { "user-agent": b.userAgent, cookie: Object.entries(b.cookies).map(([k, val]) => `${k}=${encodeURIComponent(val)}`).join("; ") },
    });

  it("1. На доске, в архиве и в очереди Одобрения — кадр; вертикальное знает свою форму", async () => {
    const id = newVideo("Стенд развал-схождения");
    const cards = (await admin.get("/api/videos/board")).json.columns.flatMap((c: any) => c.items);
    expect(cards.find((c: any) => c.id === id).thumb).toEqual({ v: 1, w: 1080, h: 1920 });
    expect((await ops.erzhan!.b.get("/api/videos/archive")).json.items[0].thumb).toEqual({ v: 1, w: 1080, h: 1920 });
    expect((await admin.get(`/api/videos/${id}`)).json.thumb).toEqual({ v: 1, w: 1080, h: 1920 });

    t.db.prepare("UPDATE videos SET status = 'awaiting_approval' WHERE id = ?").run(id);
    expect((await admin.get("/api/approval/queue")).json.items[0].thumb).toEqual({ v: 1, w: 1080, h: 1920 });

    const r = await thumb(admin, id, 1);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("image/jpeg");
    expect(r.rawPayload.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    // Кадр снят один раз и лежит рядом с файлом
    expect((await thumb(ops.erzhan!.b, id, 1)).statusCode).toBe(200);
    expect(t.frame.calls).toHaveLength(1);
    expect(fs.existsSync(thumbPath(currentFile(t.ctx, id)!.path))).toBe(true);
  });

  it("2. При замене файла — новый кадр, у прежней версии остаётся свой", async () => {
    const id = newVideo("Замена масла");
    expect((await thumb(ops.erzhan!.b, id)).statusCode).toBe(200);
    await replaceFile(t.ctx, getPerson(t.ctx, ops.erzhan!.id)!, id, newFile("v2.mp4", { width: 1920, height: 1080, durationSec: 0.8 }), "panel");
    const v = (await ops.erzhan!.b.get(`/api/videos/${id}`)).json;
    expect(v.thumb).toEqual({ v: 2, w: 1920, h: 1080 });
    expect((await thumb(ops.erzhan!.b, id, 2)).statusCode).toBe(200);
    expect(t.frame.calls.map((c) => [path.basename(c.file).replace(/-\w+\./, "."), c.at])).toEqual([["v1.mov", 1.5], ["v2.mp4", 0.24]]);
    expect((await thumb(ops.erzhan!.b, id, 1)).statusCode).toBe(200);
    expect(t.frame.calls).toHaveLength(2);
  });

  it("3. Кадр видят только те, кто видит Видео", async () => {
    const id = newVideo("Только Ержан");
    expect((await thumb(ops.aidar!.b, id)).statusCode).toBe(404);
    expect((await thumb(new Browser(app), id)).statusCode).toBe(401);
    expect(t.frame.calls).toHaveLength(0);
    expect((await thumb(admin, id)).statusCode).toBe(200);
  });

  it("4. Видео до обновления: работник делает недостающие кадры; без ffmpeg — заглушка, без сбоя", async () => {
    const a = newVideo("Старое раз");
    const b = newVideo("Старое два");
    fs.rmSync(currentFile(t.ctx, b)!.path); // файл уже удалён — кадра не будет, но и ошибки нет
    expect(await makeMissingThumbs(t.ctx)).toBe(1);
    expect(fs.existsSync(thumbPath(currentFile(t.ctx, a)!.path))).toBe(true);
    expect(await makeMissingThumbs(t.ctx)).toBe(0);
    expect((await thumb(admin, b)).statusCode).toBe(404);

    t.frame.result = { ok: false, reason: "на сервере нет ffmpeg" };
    const c = newVideo("Без ffmpeg");
    expect((await thumb(admin, c)).statusCode).toBe(404);
    expect(await makeMissingThumbs(t.ctx)).toBe(0);
    expect(fs.readdirSync(path.dirname(currentFile(t.ctx, c)!.path)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("метка кадра — не дальше конца ролика", () => {
    expect(frameAt(null)).toBe(0);
    expect(frameAt(0.5)).toBeCloseTo(0.15);
    expect(frameAt(600)).toBe(1.5);
  });
});

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasFfmpeg)("кадр настоящим ffmpeg", () => {
  it("вертикальное и горизонтальное — целиком, длинная сторона до 640; метка за концом — первый кадр", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-th-"));
    const ctx = createCtx(loadConfig({ DATABASE_PATH: ":memory:" }), openDb(":memory:"));
    const size = (f: string) =>
      execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", f]).toString().trim();
    const make = (name: string, s: string) => {
      const f = path.join(dir, name);
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `testsrc=size=${s}:rate=10:duration=1`, "-f", "mov", "-y", f]);
      return f;
    };
    const vert = make("v.mov", "720x1280");
    const hor = make("h.mov", "1280x720");
    expect(await ctx.extractFrame(vert, path.join(dir, "v.jpg"), 0.3)).toEqual({ ok: true });
    expect(size(path.join(dir, "v.jpg"))).toBe("360,640");
    expect(await ctx.extractFrame(hor, path.join(dir, "h.jpg"), 5)).toEqual({ ok: true });
    expect(size(path.join(dir, "h.jpg"))).toBe("640,360");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
