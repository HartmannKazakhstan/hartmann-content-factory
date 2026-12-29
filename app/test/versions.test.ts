// Тикет 51 (B, C): версия файла у задач ИИ и у текстов. Замена файла на любом шаге не выпускает текст от старого файла.
// «Видео» в тестах — файл со словом; заглушка расшифровки возвращает это слово, заглушка ИИ ставит его в текст.
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb } from "../src/db/index.ts";
import { migrations } from "../src/db/migrations.ts";
import type { Platform } from "../src/domain/types.ts";
import { FakeAdapter } from "../src/platforms/adapter.ts";
import { handleUpdate } from "../src/services/bot.ts";
import { getPerson } from "../src/services/people.ts";
import { publicationsOf, runNextPublication } from "../src/services/publications.ts";
import { runNextTextJob } from "../src/services/texts.ts";
import { createVideo, getVideo, replaceFile } from "../src/services/videos.ts";
import { Browser, installAdmin, linkIn, makeApp, makeCtx, startPayload, tokenFrom, type T } from "./helpers.ts";

const ERZHAN = { id: 7001, first_name: "Ержан" };
const probe = { container: "MOV", videoCodec: "HEVC", width: 1080, height: 1920, durationSec: 20 };

describe("версия файла у текстов (тикет 51)", () => {
  let t: T;
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: Browser;
  let erzhan: Browser;
  let youtube: FakeAdapter;
  let telegram: FakeAdapter;
  /** Что сделать посреди шага: пока идёт расшифровка или пока ИИ пишет ответ. */
  let during: { transcribe?: () => Promise<unknown>; write?: () => Promise<unknown> };
  let calls: string[];

  beforeEach(async () => {
    t = makeCtx({ env: { TELEGRAM_BOT_TOKEN: "123:abc", OPENAI_API_KEY: "sk-test" } });
    during = {};
    calls = [];
    const once = async (k: "transcribe" | "write") => {
      const f = during[k];
      during[k] = undefined;
      await f?.();
    };
    t.ctx.extractAudio = async (file, out) => {
      if (fs.readFileSync(file, "utf8") === "битый") return { ok: false, noAudio: false, reason: "файл повреждён" };
      fs.copyFileSync(file, out);
      return { ok: true };
    };
    t.ctx.fetch = (async (url: string, init: RequestInit) => {
      const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      if (String(url).endsWith("/audio/transcriptions")) {
        const word = await ((init.body as FormData).get("file") as Blob).text();
        calls.push(`расшифровка ${word}`);
        await once("transcribe");
        return ok({ text: `слово-${word}`, languages: [{ code: "ru" }] });
      }
      const prompt = JSON.parse(init.body as string).input[1].content as string;
      const word = /слово-(\S+)/.exec(prompt)?.[1] ?? "нет";
      calls.push(`тексты ${word}`);
      await once("write");
      const posts = (["youtube", "telegram", "instagram"] as Platform[]).filter((p) => prompt.includes(p))
        .map((p) => ({ platform: p, title: p === "youtube" ? `Про ${word}` : "", text: `Пост про ${word}.`, hashtags: [] }));
      return ok({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ name: `Видео ${word}`, posts }) }] }] });
    }) as unknown as typeof fetch;
    youtube = new FakeAdapter("youtube");
    telegram = new FakeAdapter("telegram");
    t.ctx.adapters = { youtube, telegram };
    app = await makeApp(t);
    admin = await installAdmin(t, app);
    const inv = await admin.post("/api/invitations", { role: "operator" });
    await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, `/start ${startPayload(inv.json.link)}`));
    erzhan = new Browser(app);
    await erzhan.post("/api/auth/create-login", { token: tokenFrom(linkIn(t.telegram.lastTo(ERZHAN.id)!.text)!), login: "erzhan", password: "пароль-оператора-1" });
    t.db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('models', ?, '2026-01-01') ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify({ texts: "gpt-6-luna" }));
  });

  const person = (login: string) => getPerson(t.ctx, (t.db.prepare("SELECT id FROM people WHERE login = ?").get(login) as { id: number }).id)!;
  const newFile = (word: string) => {
    const file = path.join(t.dir, `${Math.random()}.mov`);
    fs.writeFileSync(file, word);
    return { path: file, name: `${word}.MOV`, size: 1000, probe };
  };
  const newVideo = (login: string, word: string, time: any = { kind: "now" }, platforms: Platform[] = ["youtube", "telegram"]) =>
    createVideo(t.ctx, person(login), { source: "panel", comment: "", file: newFile(word), choice: { platforms, time } }).id;
  const replace = (id: number, word: string, login = "timur") => replaceFile(t.ctx, person(login), id, newFile(word), "panel");
  const runTexts = async () => {
    while (await runNextTextJob(t.ctx)) {
      /* очередь */
    }
  };
  const publish = async () => {
    for (const p of ["youtube", "telegram"] as Platform[]) while (await runNextPublication(t.ctx, p)) {
      /* очередь */
    }
  };
  const card = async (id: number, b = admin) => (await b.get(`/api/videos/${id}`)).json;
  const bodies = (v: any) => Object.fromEntries(v.texts.items.map((i: any) => [i.platform, i.body]));
  const immediate = () => t.db.prepare("UPDATE people SET publish_mode = 'immediate' WHERE login = 'erzhan'").run();

  describe("B. замена, пока тексты готовятся", () => {
    const outcome = async (id: number) => {
      const v = await card(id);
      expect(v).toMatchObject({ status: "approved", title: "Видео новый", texts: { transcript: "слово-новый" }, approval: { newFile: false } });
      expect(bodies(v)).toEqual({ youtube: "Пост про новый.", telegram: "Пост про новый." });
      await publish();
      expect(youtube.calls.map((c) => [fs.readFileSync(c.videoPath, "utf8"), c.text])).toEqual([["новый", "Пост про новый."]]);
    };

    it("до старта задачи — тексты сразу по новому файлу", async () => {
      const id = newVideo("timur", "старый");
      await replace(id, "новый");
      await runTexts();
      expect(calls).toEqual(["расшифровка новый", "тексты новый"]);
      await outcome(id);
    });

    it("во время расшифровки — старая Расшифровка не сохраняется, ИИ по ней не спрашивают", async () => {
      const id = newVideo("timur", "старый");
      during.transcribe = () => replace(id, "новый");
      expect(await runNextTextJob(t.ctx)).toBe(true);
      expect(await card(id)).toMatchObject({ status: "texts_pending", texts: { transcript: null, working: true } });
      await runTexts();
      expect(calls).toEqual(["расшифровка старый", "расшифровка новый", "тексты новый"]);
      await outcome(id);
    });

    it("во время ответа ИИ — ответ не сохраняется, статус не двигается, тексты пишутся заново", async () => {
      const id = newVideo("timur", "старый");
      during.write = () => replace(id, "новый");
      expect(await runNextTextJob(t.ctx)).toBe(true);
      expect(await card(id)).toMatchObject({ status: "texts_pending", texts: { working: true } });
      expect(t.db.prepare("SELECT COUNT(*) AS n FROM video_texts").get()).toEqual({ n: 0 });
      expect(publicationsOf(t.ctx, id)).toEqual([]);
      await runTexts();
      expect(calls).toEqual(["расшифровка старый", "тексты старый", "расшифровка новый", "тексты новый"]);
      await outcome(id);
    });

    it("Оператор в Режиме «сразу»: то же самое, задача помнит версию файла", async () => {
      immediate();
      const id = newVideo("erzhan", "старый");
      during.write = () => replace(id, "новый", "erzhan");
      await runTexts();
      expect(t.db.prepare("SELECT file_version, error, done_at IS NOT NULL AS done FROM text_jobs WHERE video_id = ?").all(id)).toEqual([{ file_version: 2, error: null, done: 1 }]);
      await outcome(id);
    });

    it("ошибка от старого файла после замены не ставит «Ошибку текстов»", async () => {
      const id = newVideo("timur", "старый");
      during.transcribe = async () => {
        await replace(id, "новый");
        throw new Error("связь оборвалась");
      };
      await runTexts();
      expect(t.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'texts_error'").get()).toEqual({ n: 0 });
      await outcome(id);
    });

    it("в «Ошибке текстов»: после замены «Повторить» пишет по новому файлу", async () => {
      const id = newVideo("timur", "битый");
      await runTexts();
      expect((await card(id)).status).toBe("texts_error");
      await replace(id, "новый");
      expect((await card(id)).status).toBe("texts_error");
      expect((await admin.post(`/api/videos/${id}/texts/retry`)).status).toBe(200);
      await runTexts();
      await outcome(id);
    });

    it("«Переписать ИИ» и замена во время ответа: сохраняется вариант по новому файлу, у других Площадок остаётся предупреждение", async () => {
      const id = newVideo("erzhan", "старый");
      await runTexts();
      await erzhan.post(`/api/videos/${id}/texts/telegram/rewrite`);
      during.write = () => replace(id, "новый", "erzhan");
      await runTexts();
      const v = await card(id);
      expect(bodies(v)).toEqual({ youtube: "Пост про старый.", telegram: "Пост про новый." });
      expect(v.approval).toMatchObject({ newFile: true, staleTexts: ["youtube"] });
      expect(v.status).toBe("awaiting_approval");
    });

    it("Видео отозвали во время ответа ИИ — задача закрывается, новых запросов нет", async () => {
      const id = newVideo("erzhan", "старый");
      await runTexts();
      await erzhan.post(`/api/videos/${id}/texts/telegram/rewrite`);
      during.write = async () => {
        await replace(id, "новый", "erzhan");
        await erzhan.post(`/api/videos/${id}/withdraw`);
      };
      await runTexts();
      expect(calls.filter((c) => c.startsWith("тексты"))).toHaveLength(2);
      expect((await card(id)).texts.working).toBe(false);
      expect(getVideo(t.ctx, id)!.status).toBe("withdrawn");
    });
  });

  describe("C. текст от другой версии молча не выходит", () => {
    const approveBody = { platforms: ["youtube", "telegram"], time: { kind: "now" } };

    it("Доработка с новым файлом: тексты сами не переписываются, Админ видит предупреждение и может одобрить прежний текст", async () => {
      const id = newVideo("erzhan", "старый");
      await runTexts();
      await admin.post(`/api/videos/${id}/rework`, { comment: "Перезапиши звук" });
      await replace(id, "новый", "erzhan");
      await runTexts();
      let v = await card(id);
      expect(v).toMatchObject({ status: "awaiting_approval", approval: { newFile: true, staleTexts: ["youtube", "telegram"] } });
      expect(bodies(v).youtube).toBe("Пост про старый.");
      // Страница Админа открыта ещё со старым файлом: одобрить вслепую нельзя
      for (const fileVersion of [undefined, 1]) {
        const r = await admin.post(`/api/videos/${id}/approve`, { ...approveBody, fileVersion });
        expect(r.status).toBe(400);
        expect(r.json.message).toMatch(/Файл заменён/);
      }
      v = (await admin.post(`/api/videos/${id}/approve`, { ...approveBody, fileVersion: 2 })).json;
      expect(v).toMatchObject({ status: "approved", approval: { newFile: false } });
      await publish();
      expect(youtube.calls.map((c) => [fs.readFileSync(c.videoPath, "utf8"), c.text])).toEqual([["новый", "Пост про старый."]]);
    });

    it("файл заменили, тексты переписали, а страница Админа старая — одобрить непросмотренный файл нельзя", async () => {
      const id = newVideo("erzhan", "старый");
      await runTexts();
      await replace(id, "новый", "erzhan");
      await erzhan.post(`/api/videos/${id}/texts/by-file`);
      await runTexts();
      expect((await admin.post(`/api/videos/${id}/approve`, { ...approveBody, fileVersion: 1 })).json.message).toMatch(/Файл заменён/);
      expect((await admin.post(`/api/videos/${id}/approve`, { ...approveBody, fileVersion: 2 })).status).toBe(200);
    });

    it("новая Площадка после замены: её текст по новому файлу, у остальных предупреждение остаётся", async () => {
      const id = newVideo("erzhan", "старый", { kind: "now" }, ["youtube"]);
      await runTexts();
      await replace(id, "новый", "erzhan");
      await admin.post(`/api/videos/${id}/approval/proposal`, approveBody);
      await runTexts();
      const v = await card(id);
      expect(bodies(v)).toEqual({ youtube: "Пост про старый.", telegram: "Пост про новый." });
      expect(v.approval.staleTexts).toEqual(["youtube"]);
    });

    const scheduled = async () => {
      immediate();
      const id = newVideo("erzhan", "старый", { kind: "exact", at: "2026-12-21T12:00:00Z" });
      await runTexts();
      expect(getVideo(t.ctx, id)!.status).toBe("approved");
      const r = await replace(id, "новый", "erzhan");
      expect(r).toEqual({ version: 2, resubmitted: false, textsHeld: true });
      t.advance(3 * 3600_000 + 1000);
      await publish();
      expect(youtube.calls).toEqual([]);
      expect(publicationsOf(t.ctx, id).map((p) => p.status)).toEqual(["scheduled", "scheduled"]);
      const v = await card(id, erzhan);
      expect(v.approval).toMatchObject({ newFile: true, can: { keepTexts: true, rewriteByFile: true } });
      expect(v.publications.youtube.waitsTexts).toBe(true);
      return id;
    };

    it("замена до выхода в Режиме «сразу»: Публикации ждут решения; переписали — выходят сами", async () => {
      const id = await scheduled();
      expect((await erzhan.post(`/api/videos/${id}/texts/by-file`)).status).toBe(200);
      await publish();
      expect(youtube.calls).toEqual([]); // ИИ ещё пишет
      await runTexts();
      await publish();
      expect(youtube.calls.map((c) => [fs.readFileSync(c.videoPath, "utf8"), c.text])).toEqual([["новый", "Пост про новый."]]);
      expect(getVideo(t.ctx, id)!.status).toBe("completed");
    });

    it("…или автор оставил прежние тексты — выходят с ними; ещё одна замена спрашивает снова", async () => {
      const id = await scheduled();
      const v = (await erzhan.post(`/api/videos/${id}/texts/keep`, { fileVersion: 2 })).json;
      expect(v.approval).toMatchObject({ newFile: false, can: { keepTexts: false } });
      await replace(id, "третий", "erzhan");
      await publish();
      expect(youtube.calls).toEqual([]);
      // Страница со второй версией уже не решает за третью
      expect((await erzhan.post(`/api/videos/${id}/texts/keep`, { fileVersion: 2 })).status).toBe(400);
      expect((await erzhan.post(`/api/videos/${id}/texts/keep`, { fileVersion: 3 })).status).toBe(200);
      await publish();
      expect(youtube.calls.map((c) => [fs.readFileSync(c.videoPath, "utf8"), c.text])).toEqual([["третий", "Пост про старый."]]);
    });

    it("переписали одну Площадку — выходит только она", async () => {
      const id = await scheduled();
      await erzhan.post(`/api/videos/${id}/texts/telegram/rewrite`);
      await runTexts();
      await publish();
      expect(telegram.calls.map((c) => c.text)).toEqual(["Пост про новый."]);
      expect(youtube.calls).toEqual([]);
      expect((await card(id)).approval.staleTexts).toEqual(["youtube"]);
    });

    it("«оставить прежние» — только у одобренного Видео: на Одобрении решает Админ", async () => {
      const id = newVideo("erzhan", "старый");
      await runTexts();
      await replace(id, "новый", "erzhan");
      expect((await card(id, erzhan)).approval.can.keepTexts).toBe(false);
      expect((await erzhan.post(`/api/videos/${id}/texts/keep`, { fileVersion: 2 })).status).toBe(400);
    });

    it("старые строки без версии выпуск не ломают; предупреждение — по версии Расшифровки, как раньше", async () => {
      immediate();
      const id = newVideo("erzhan", "старый", { kind: "exact", at: "2026-12-21T12:00:00Z" });
      await runTexts();
      await replace(id, "новый", "erzhan");
      t.db.exec("UPDATE video_texts SET file_version = NULL");
      expect((await card(id)).approval.newFile).toBe(true);
      t.advance(3 * 3600_000 + 1000);
      await publish();
      expect(youtube.calls).toHaveLength(1);
      expect(publicationsOf(t.ctx, id).every((p) => p.status === "published")).toBe(true);
    });

    it("файл уже выходит — заменить нельзя", async () => {
      const id = newVideo("timur", "старый");
      await runTexts();
      let error = "";
      youtube.publish = async () => {
        await replace(id, "новый").catch((e) => (error = e.message));
        return { ok: true, externalId: "1", url: null };
      };
      await publish();
      expect(error).toMatch(/Заменить файл уже нельзя/);
    });
  });

  describe("Публикация вышла, пока ИИ писал (тикет 52)", () => {
    const planned = async () => {
      const id = newVideo("timur", "ролик", { kind: "exact", at: "2026-12-21T12:00:00Z" });
      await runTexts();
      expect(getVideo(t.ctx, id)!.status).toBe("approved");
      t.db.exec("UPDATE video_texts SET body = 'Прежний текст.'");
      return id;
    };
    const goOut = async () => {
      t.advance(3 * 3600_000 + 1000);
      await publish();
    };
    const item = (v: any, p: Platform) => v.texts.items.find((i: any) => i.platform === p);

    it("«Переписать ИИ»: в карточке остаётся вышедший текст и видна причина", async () => {
      const id = await planned();
      expect((await admin.post(`/api/videos/${id}/texts/telegram/rewrite`)).status).toBe(200);
      during.write = goOut;
      await runTexts();
      expect(telegram.calls.map((c) => c.text)).toEqual(["Прежний текст."]);
      const v = await card(id);
      expect(item(v, "telegram")).toMatchObject({ body: "Прежний текст.", working: false, error: expect.stringMatching(/уже выходит или вышла/) });
      expect(v.status).toBe("completed");
    });

    it("Публикация ещё выходит, когда ИИ ответил, — текст тоже прежний", async () => {
      const id = await planned();
      await admin.post(`/api/videos/${id}/texts/telegram/rewrite`);
      telegram.publish = async () => {
        await runTexts();
        return { ok: true, externalId: "1", url: null };
      };
      await goOut();
      expect(bodies(await card(id)).telegram).toBe("Прежний текст.");
    });

    it("вышла до начала задачи — ИИ не спрашивают", async () => {
      const id = await planned();
      await admin.post(`/api/videos/${id}/texts/telegram/rewrite`);
      await goOut();
      calls = [];
      await runTexts();
      expect(calls).toEqual([]);
      expect(bodies(await card(id)).telegram).toBe("Прежний текст.");
    });

    it("смена языка: вышедшая Площадка с прежним текстом, остальные — с новым", async () => {
      const id = await planned();
      expect((await admin.post(`/api/videos/${id}/texts/language`, { language: "kz" })).status).toBe(200);
      t.db.exec("UPDATE publications SET scheduled_at = '2026-12-22T12:00:00Z', next_attempt_at = '2026-12-22T12:00:00Z' WHERE platform = 'youtube'");
      during.write = goOut;
      await runTexts();
      const v = await card(id);
      expect(bodies(v)).toEqual({ youtube: "Пост про ролик.", telegram: "Прежний текст." });
      expect(item(v, "telegram").language).toBe("ru");
      expect(v.texts.rewriteError).toMatch(/Telegram.*уже выходит или вышла/);
    });

    it("Админ поправил вышедший пост — поздний ответ ИИ правку не затирает", async () => {
      const id = await planned();
      await admin.post(`/api/videos/${id}/texts/telegram/rewrite`);
      during.write = async () => {
        await goOut();
        const pub = publicationsOf(t.ctx, id).find((p) => p.platform === "telegram")!;
        expect((await admin.post(`/api/publications/${pub.id}/text`, { body: "Правка Админа.", signature: "", hashtags: "" })).status).toBe(200);
      };
      await runTexts();
      expect(bodies(await card(id)).telegram).toBe("Правка Админа.");
    });

    it("попытка не удалась и ждёт повтора — новый текст сохраняется и выходит", async () => {
      const id = await planned();
      await admin.post(`/api/videos/${id}/texts/telegram/rewrite`);
      const publishOk = telegram.publish.bind(telegram);
      telegram.publish = async () => ({ ok: false, error: "нет связи" });
      during.write = goOut;
      await runTexts();
      telegram.publish = publishOk;
      t.advance(11 * 60_000);
      await publish();
      expect(telegram.calls.map((c) => c.text)).toEqual(["Пост про ролик."]);
      expect(bodies(await card(id)).telegram).toBe("Пост про ролик.");
    });
  });

  it("миграция 18: у старых текстов версии нет", () => {
    const db = openDb(":memory:");
    migrate(db, migrations.filter((m) => m.id < 18));
    db.exec(`INSERT INTO people (role, display_name) VALUES ('admin', 'А');
      INSERT INTO videos (author_id, source, status, status_at, title, created_at, updated_at) VALUES (1, 'panel', 'approved', '', 'В', '', '');
      INSERT INTO video_texts (video_id, platform, language, body, updated_at) VALUES (1, 'youtube', 'ru', 'Текст', '')`);
    migrate(db);
    expect(db.prepare("SELECT body, file_version, accepted_version FROM video_texts").get()).toEqual({ body: "Текст", file_version: null, accepted_version: null });
  });
});
