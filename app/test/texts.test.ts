// Часть 4 «Тексты» (тикет 28): расшифровка, тексты по Площадкам, постоянные хештеги и подпись,
// «Переписать ИИ», смена языка, ручная правка, «Ошибка текстов» и «Повторить». OpenAI и Claude — заглушки.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db/index.ts";
import { createCtx } from "../src/services/create-ctx.ts";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_CHARS, SYSTEM_PROMPT, buildPrompt, canEditTexts, composePost, noDashes, parseAiResult, partsFromAi, postProblem } from "../src/domain/texts.ts";
import { defaultSettings } from "../src/domain/settings.ts";
import type { Platform } from "../src/domain/types.ts";
import { handleUpdate } from "../src/services/bot.ts";
import { getPerson } from "../src/services/people.ts";
import { enqueueOrphans, runNextTextJob } from "../src/services/texts.ts";
import { createVideo } from "../src/services/videos.ts";
import { Browser, installAdmin, linkIn, makeApp, makeCtx, startPayload, tokenFrom, type T } from "./helpers.ts";

type App = Awaited<ReturnType<typeof makeApp>>;
const ERZHAN = { id: 7001, first_name: "Ержан" };

// ---------- заглушки ИИ: ответ выбирается по адресу запроса

type Reply = { status: number; body: unknown };
const posts = (list: Platform[], over: Partial<Record<Platform, string>> = {}) => ({
  name: "Диагностика Camry сканером",
  posts: list.map((p) => ({
    platform: p,
    title: p === "youtube" ? "Launch X431: Camry за 5 минут" : "",
    text: over[p] ?? `Диагностика Camry за 5 минут (${p}).`,
    hashtags: ["#диагностика", "launch x431", "#Диагностика"],
  })),
});
const openaiTexts = (json: unknown): Reply => ({
  status: 200,
  body: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(json) }] }] },
});
const claudeTexts = (json: unknown): Reply => ({
  status: 200,
  body: {
    id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn", stop_sequence: null,
    content: [{ type: "text", text: JSON.stringify(json) }],
    usage: { input_tokens: 10, output_tokens: 10 },
  },
});

async function addOperator(t: T, app: App, admin: Browser) {
  const inv = await admin.post("/api/invitations", { role: "operator" });
  await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, `/start ${startPayload(inv.json.link)}`));
  const b = new Browser(app);
  const r = await b.post("/api/auth/create-login", { token: tokenFrom(linkIn(t.telegram.lastTo(ERZHAN.id)!.text)!), login: "erzhan", password: "пароль-оператора-1" });
  if (r.status !== 200) throw new Error(JSON.stringify(r.json));
  return b;
}

describe("правила текстов", () => {
  const s = defaultSettings().platforms;
  it("ответ ИИ: хештеги чистятся и без повторов, Telegram без хештегов, нет Площадки — ошибка", () => {
    const r = parseAiResult(posts(["youtube", "telegram"]), ["youtube", "telegram"]);
    expect(r.posts.youtube).toMatchObject({ title: "Launch X431: Camry за 5 минут", hashtags: ["#диагностика", "#launch_x431"] });
    expect(r.posts.telegram!.hashtags).toEqual([]);
    expect(() => parseAiResult(posts(["youtube"]), ["youtube", "threads"])).toThrow(/Threads/);
  });

  it("пост = текст ИИ + подпись + постоянные хештеги и хештеги ИИ; длинный текст укорачивается под лимит", () => {
    const ig = { ...s.instagram, hashtags: ["#hartmann", "#диагностика"], signature: "Hartmann Kazakhstan · +7 700 000 00 00" };
    const parts = partsFromAi("instagram", { title: "", body: "Камри за 5 минут.", hashtags: ["#Диагностика", "#camry"] }, ig);
    expect(parts.hashtags).toEqual(["#hartmann", "#диагностика", "#camry"]);
    expect(composePost(parts)).toBe("Камри за 5 минут.\n\nHartmann Kazakhstan · +7 700 000 00 00\n\n#hartmann #диагностика #camry");
    const long = partsFromAi("threads", { title: "", body: "а".repeat(900), hashtags: [] }, s.threads);
    expect(composePost(long).length).toBeLessThanOrEqual(MAX_CHARS.threads);
    expect(postProblem("threads", { title: "", body: "б".repeat(501), signature: "", hashtags: [] })).toMatch(/больше лимита 500/);
    expect(postProblem("youtube", { title: "", body: "текст", signature: "", hashtags: [] })).toMatch(/заголовок/);
  });

  it("запрос: язык Площадки, инструкция, постоянные хештеги, подсказка Оператора", () => {
    const prompt = buildPrompt({
      transcript: "Сәлеметсіз бе",
      comment: "Упомяни обучение",
      platforms: [
        { platform: "youtube", language: "both", instruction: "Коротко.", fixedHashtags: ["#hartmann"], signature: "" },
        { platform: "instagram", language: "kz", instruction: "", fixedHashtags: [], signature: "" },
      ],
    });
    expect(prompt).toMatch(/youtube[\s\S]*двух языках[\s\S]*заголовок по-русски/);
    expect(prompt).toMatch(/instagram[\s\S]*казахском/);
    expect(prompt).toMatch(/Уже будут добавлены хештеги: #hartmann/);
    expect(prompt).toMatch(/Упомяни обучение/);
  });

  it("Комментарий Оператора главнее Расшифровки, призыв обязателен; промпт без длинного тире (тикет 50)", () => {
    const comment = "Экскурсия у наших партнеров ESM! Как производят и обслуживают коммунальную технику в Казахстане! Полный выпуск на нашем Youtube канале";
    const prompt = buildPrompt({
      transcript: "Здесь мы видим цех сборки мусоровозов",
      comment,
      platforms: [{ platform: "facebook", language: "ru", instruction: "Коротко: 1–2 предложения — польза.", fixedHashtags: [], signature: "" }],
    });
    // Комментарий идёт первым, целиком, и назван главным; Расшифровка только дополняет
    expect(prompt.indexOf(comment)).toBeLessThan(prompt.indexOf("цех сборки"));
    expect(prompt).toMatch(/Комментарий Оператора \(главный смысл поста, его факты и призывы обязательно/);
    expect(prompt).toMatch(/Расшифровка[^\n]*только дополняет/);
    expect(SYSTEM_PROMPT).toMatch(/главная мысль, призывы и факты для читателя[^\n]*обязательно попадают в текст каждой Площадки/);
    expect(SYSTEM_PROMPT).not.toMatch(/не копируй дословно/);
    // Длина 1-2 предложения, но явная длина в инструкции Площадки главнее (решение пользователя 24.12.2026)
    expect(SYSTEM_PROMPT).toMatch(/1 или 2 предложения[^\n]*Если в инструкции Площадки прямо указана другая длина, следуй инструкции Площадки/);
    // Тире запрещено; кроме строки с самим запретом, в промпте и инструкциях по умолчанию тире нет
    const banLine = SYSTEM_PROMPT.split("\n").filter((l) => /[—–]/.test(l));
    expect(banLine).toEqual([expect.stringMatching(/^Никогда не ставь длинное тире/)]);
    const withoutChecks = prompt.split("\n").filter((l) => !/нет ли «—» и «–»/.test(l)).join("\n");
    expect(withoutChecks).not.toMatch(/[—–]/);
    expect(prompt).toContain("Инструкция Площадки: Коротко: 1-2 предложения, польза.");
    for (const p of Object.values(s)) expect(p.instruction).not.toMatch(/[—–]/);
  });

  it("без YouTube в Комментарии в промпте нет «полного выпуска»; свой общий призыв разрешён, факты не выдумывать (тикет 50)", () => {
    const prompt = buildPrompt({
      transcript: "Показываем стенд для форсунок",
      comment: "Новый стенд для форсунок в шоуруме Алматы",
      platforms: [{ platform: "instagram", language: "ru", instruction: "", fixedHashtags: [], signature: "" }],
    });
    const all = `${SYSTEM_PROMPT}\n${prompt}`;
    expect(all).not.toMatch(/YouTube-канал|полный выпуск|приходите на обучение/i);
    expect(SYSTEM_PROMPT).toMatch(/Факты бери только из Комментария Оператора, Заметки и видео, ничего не выдумывай/);
    expect(SYSTEM_PROMPT).toMatch(/Если в Комментарии есть призыв, он обязателен и главный\. Если призыва в Комментарии нет, добавь свой короткий уместный призыв[^\n]*без выдуманных фактов/);
    expect(SYSTEM_PROMPT).not.toMatch(/нет призыва в тексте|Своих призывов не добавляй/);
  });

  it("пост креативный, а не пересказ: крючок, смысл, призыв; сценарий в Комментарии не пересказывать (тикет 50, 25.12)", () => {
    expect(SYSTEM_PROMPT).toMatch(/крючок[^\n]*затем смысл и польза видео одной фразой, затем призыв/);
    expect(SYSTEM_PROMPT).toMatch(/Не пересказывай сюжет и реплики из видео/);
    expect(SYSTEM_PROMPT).toMatch(/Не задавай вопрос, чтобы тут же на него ответить/);
    expect(SYSTEM_PROMPT).toMatch(/Если Комментарий описывает сценку или сценарий видео[^\n]*не пересказывай его\. Найди главную мысль/);
    expect(SYSTEM_PROMPT).toMatch(/1 или 2 предложения на каждом языке/);
    const prompt = buildPrompt({
      transcript: "",
      comment: "Клиент: «Брат, у меня машина не заводится». Мастер достаёт сканер. Финальная надпись: «Иногда дешевле сканер купить»",
      platforms: [{ platform: "threads", language: "both", instruction: "", fixedHashtags: [], signature: "" }],
    });
    expect(prompt).toMatch(/Перед ответом проверь каждый текст: есть ли крючок и призыв[^\n]*не пересказ ли это видео, не длиннее ли 2 предложений на язык/);
  });

  it("тире в ответе ИИ заменяется запятой, дефисом или убирается по смыслу (тикет 50)", () => {
    expect(noDashes("Экскурсия у ESM — как делают технику")).toBe("Экскурсия у ESM, как делают технику");
    expect(noDashes("Скидка 10–15% на стенды 2026—2027")).toBe("Скидка 10-15% на стенды 2026-2027");
    expect(noDashes("Смотрите полный выпуск! — на YouTube")).toBe("Смотрите полный выпуск! на YouTube");
    expect(noDashes("— Привет\n– Пока")).toBe("- Привет\n- Пока");
    expect(noDashes("Полный выпуск на канале —")).toBe("Полный выпуск на канале");
    expect(noDashes("Алматы—Астана")).toBe("Алматы-Астана");
    const r = parseAiResult(posts(["youtube", "facebook"], { youtube: "ESM — коммунальная техника", facebook: "Экскурсия — полный выпуск на YouTube" }), ["youtube", "facebook"]);
    expect(r.posts.facebook!.body).toBe("Экскурсия, полный выпуск на YouTube");
    expect(r.posts.youtube!.body).not.toMatch(/[—–]/);
    const titled = parseAiResult({ name: "ESM — экскурсия", posts: [{ platform: "youtube", title: "ESM — экскурсия", text: "Текст.", hashtags: [] }] }, ["youtube"]);
    expect(titled.name).toBe("ESM, экскурсия");
    expect(titled.posts.youtube!.title).toBe("ESM, экскурсия");
  });

  it("кто правит тексты: Админ; Оператор — своё до Одобрения, в Режиме «сразу» — и после", () => {
    const op = { id: 2, role: "operator" as const, publishMode: "after_approval" as const };
    expect(canEditTexts(op, { authorId: 2, status: "awaiting_approval" })).toBe(true);
    expect(canEditTexts(op, { authorId: 2, status: "approved" })).toBe(false);
    expect(canEditTexts({ ...op, publishMode: "immediate" }, { authorId: 2, status: "approved" })).toBe(true);
    expect(canEditTexts(op, { authorId: 3, status: "awaiting_approval" })).toBe(false);
    expect(canEditTexts({ id: 1, role: "admin", publishMode: "immediate" }, { authorId: 2, status: "texts_pending" })).toBe(false);
  });
});

describe("Тексты публикации", () => {
  let t: T;
  let app: App;
  let admin: Browser;
  let erzhan: Browser;
  let reply: (url: string) => Reply;

  beforeEach(async () => {
    reply = () => ({ status: 200, body: {} });
    t = makeCtx({ env: { TELEGRAM_BOT_TOKEN: "123:abc", OPENAI_API_KEY: "sk-test" }, fetchReply: (url) => reply(url) });
    app = await makeApp(t);
    admin = await installAdmin(t, app);
    erzhan = await addOperator(t, app, admin);
    // Эти проверки — про путь OpenAI (тикет 28); с тикета 46 по умолчанию Тексты пишет Claude Opus 5.6.
    t.db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('models', ?, '2026-01-01') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ texts: "gpt-6-luna" }));
  });

  /** Видео с выбором — как из панели или бота после «Готово». */
  const newVideo = (authorLogin: string, platforms: Platform[], comment = "Упомяни, что сканер есть в продаже") => {
    const author = t.db.prepare("SELECT id FROM people WHERE login = ?").get(authorLogin) as { id: number };
    const file = path.join(t.dir, `v-${Math.random()}.mov`);
    fs.writeFileSync(file, "video");
    return createVideo(t.ctx, getPerson(t.ctx, author.id)!, {
      source: "panel",
      comment,
      file: { path: file, name: "IMG_1.MOV", size: 1000, probe: { container: "MOV", videoCodec: "HEVC", width: 1080, height: 1920, durationSec: 20 } },
      choice: { platforms, time: { kind: "now" } },
    }).id;
  };
  const ai = (texts: (url: string) => Reply) => {
    reply = (url) => (url.endsWith("/audio/transcriptions") ? { status: 200, body: { text: "Сәлеметсіз бе, бүгін Camry тексереміз", languages: [{ code: "kk" }] } } : texts(url));
  };
  const runAll = async () => {
    while (await runNextTextJob(t.ctx)) {
      /* очередь */
    }
  };
  const saveSettings = async (fn: (s: any) => void) => {
    const s = (await admin.get("/api/settings")).json.settings;
    fn(s);
    const r = await admin.post("/api/settings", { settings: { platforms: s.platforms, models: s.models } });
    expect(r.status).toBe(200);
  };

  it("1. Тексты для всех выбранных Площадок с постоянными хештегами и подписью; Оператор — ждёт Одобрения", async () => {
    await saveSettings((s) => {
      s.platforms.instagram.hashtags = ["#hartmann"];
      s.platforms.instagram.signature = "Hartmann Kazakhstan";
      s.platforms.youtube.language = "both";
    });
    ai((url) => {
      expect(url).toBe("https://api.openai.com/v1/responses");
      return openaiTexts(posts(["youtube", "instagram", "telegram"]));
    });
    const id = newVideo("erzhan", ["youtube", "instagram", "telegram"]);
    let v = (await erzhan.get(`/api/videos/${id}`)).json;
    expect(v).toMatchObject({ status: "texts_pending", texts: { working: true } });

    await runAll();
    v = (await erzhan.get(`/api/videos/${id}`)).json;
    expect(v).toMatchObject({ status: "awaiting_approval", title: "Диагностика Camry сканером" });
    expect(v.texts.items.map((i: any) => i.platform)).toEqual(["youtube", "instagram", "telegram"]);
    const ig = v.texts.items.find((i: any) => i.platform === "instagram");
    expect(ig.full).toBe("Диагностика Camry за 5 минут (instagram).\n\nHartmann Kazakhstan\n\n#hartmann #диагностика #launch_x431");
    expect(v.texts.items[0]).toMatchObject({ title: "Launch X431: Camry за 5 минут", language: "both", model: "gpt-6-luna" });
    expect(v.texts.transcript).toMatch(/Сәлеметсіз/);
    expect(v.texts.transcriptLangs).toEqual(["kk"]);

    // Расшифровка: gpt-transcribe с подсказкой ru и kk; звук вытащен из файла Видео
    const tr = t.fetchCalls.find((c) => c.url.endsWith("/audio/transcriptions"))!;
    const form = tr.init!.body as FormData;
    expect(form.get("model")).toBe("gpt-transcribe");
    expect(form.getAll("languages[]")).toEqual(["ru", "kk"]);
    expect(t.audio.calls).toHaveLength(1);
    // Запрос текстов: строгая схема, Комментарий Оператора главный
    const req = JSON.parse(t.fetchCalls.find((c) => c.url.endsWith("/responses"))!.init!.body as string);
    expect(req).toMatchObject({ model: "gpt-6-luna", text: { format: { type: "json_schema", strict: true } } });
    expect(req.input[1].content).toMatch(/сканер есть в продаже/);

    // Уведомление Оператору «Тексты готовы»
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Тексты готовы[\s\S]*ждёт Одобрения/);
  });

  it("Видео, ждавшие текстов без задачи (загружены до Части 4), подхватываются при старте работника", async () => {
    ai(() => openaiTexts(posts(["youtube"])));
    const id = newVideo("erzhan", ["youtube"]);
    t.ctx.db.exec("DELETE FROM text_jobs");
    expect(enqueueOrphans(t.ctx)).toBe(1);
    expect(enqueueOrphans(t.ctx)).toBe(0);
    await runAll();
    expect((await erzhan.get(`/api/videos/${id}`)).json).toMatchObject({ status: "awaiting_approval" });
  });

  it("Видео Админа после текстов — сразу «Выходит»; без речи — тексты по комментарию", async () => {
    t.audio.result = { ok: false, noAudio: true, reason: "в Видео нет звука" };
    ai(() => openaiTexts(posts(["tiktok"])));
    const id = newVideo("timur", ["tiktok"]);
    await runAll();
    const v = (await admin.get(`/api/videos/${id}`)).json;
    expect(v.status).toBe("approved");
    expect(v.texts.transcript).toBe("");
    expect(t.fetchCalls.some((c) => c.url.endsWith("/audio/transcriptions"))).toBe(false);
    const req = JSON.parse(t.fetchCalls.find((c) => c.url.endsWith("/responses"))!.init!.body as string);
    expect(req.input[1].content).toMatch(/речи в видео нет/);
  });

  it("3. «Переписать ИИ» для одной Площадки и смена языка для Видео", async () => {
    ai(() => openaiTexts(posts(["youtube", "instagram"])));
    const id = newVideo("erzhan", ["youtube", "instagram"]);
    await runAll();

    ai((url) => {
      const body = JSON.parse(t.fetchCalls.at(-1)!.init!.body as string);
      expect(body.input[1].content).toMatch(/Прежний вариант[^\n]*instagram/);
      expect(url).toMatch(/responses/);
      return openaiTexts(posts(["instagram"], { instagram: "Новый вариант для Instagram." }));
    });
    let r = await erzhan.post(`/api/videos/${id}/texts/instagram/rewrite`);
    expect(r.status).toBe(200);
    expect(r.json.texts.items.find((i: any) => i.platform === "instagram").working).toBe(true);
    expect((await erzhan.post(`/api/videos/${id}/texts/instagram/rewrite`)).status).toBe(400); // уже пишется
    await runAll();
    let v = (await erzhan.get(`/api/videos/${id}`)).json;
    expect(v.texts.items.find((i: any) => i.platform === "instagram").body).toBe("Новый вариант для Instagram.");
    expect(v.texts.items.find((i: any) => i.platform === "youtube").body).toMatch(/\(youtube\)/); // не тронут
    expect(v.status).toBe("awaiting_approval");

    // Язык — казахский для всего Видео: переписываются все тексты, в запросе — казахский
    ai(() => openaiTexts(posts(["youtube", "instagram"], { youtube: "Camry 5 минутта.", instagram: "Сканермен тексеру." })));
    r = await erzhan.post(`/api/videos/${id}/texts/language`, { language: "kz" });
    expect(r.status).toBe(200);
    await runAll();
    const req = JSON.parse(t.fetchCalls.filter((c) => c.url.endsWith("/responses")).at(-1)!.init!.body as string);
    expect(req.input[1].content).toMatch(/youtube[^\n]*казахском[\s\S]*instagram[^\n]*казахском/);
    v = (await erzhan.get(`/api/videos/${id}`)).json;
    expect(v.language).toBe("kz");
    expect(v.texts.items.map((i: any) => i.language)).toEqual(["kz", "kz"]);
    expect(t.fetchCalls.filter((c) => c.url.endsWith("/audio/transcriptions"))).toHaveLength(1); // расшифровка не повторялась
  });

  it("ручная правка: проверка лимита, хештеги, кто поправил", async () => {
    ai(() => openaiTexts(posts(["threads", "youtube"])));
    const id = newVideo("erzhan", ["threads", "youtube"]);
    await runAll();
    let r = await erzhan.post(`/api/videos/${id}/texts/threads`, { body: "я".repeat(600), signature: "", hashtags: "" });
    expect(r.status).toBe(400);
    expect(r.json.message).toMatch(/больше лимита 500/);
    r = await erzhan.post(`/api/videos/${id}/texts/threads`, { body: "Сканер за 5 минут 👀", signature: "", hashtags: "сто, #автосервис" });
    expect(r.status).toBe(200);
    expect(r.json.texts.items.find((i: any) => i.platform === "threads")).toMatchObject({ full: "Сканер за 5 минут 👀\n\n#сто #автосервис", editedBy: "Ержан", model: "" });
    // После Одобрения Оператор «после Одобрения» уже не правит
    t.db.prepare("UPDATE videos SET status = 'approved' WHERE id = ?").run(id);
    expect((await erzhan.post(`/api/videos/${id}/texts/threads`, { body: "ещё" })).status).toBe(400);
    expect((await admin.post(`/api/videos/${id}/texts/threads`, { body: "Админ правит", signature: "", hashtags: "" })).status).toBe(200);
  });

  it("4. Ключ OpenAI не принят → «Ошибка текстов», Уведомления; «Повторить» после исправления", async () => {
    reply = (url) => (url.endsWith("/audio/transcriptions") ? { status: 401, body: { error: { message: "Incorrect API key provided" } } } : { status: 500, body: {} });
    const id = newVideo("erzhan", ["facebook"]);
    await runAll();
    let v = (await erzhan.get(`/api/videos/${id}`)).json;
    expect(v).toMatchObject({ status: "texts_error", statusLabel: "Ошибка текстов", texts: { textsError: "OpenAI не принял ключ: Incorrect API key provided", can: { retry: true, edit: false } } });
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Ошибка текстов[\s\S]*не принял ключ[\s\S]*Повторить/);
    const adminNote = t.db.prepare("SELECT title FROM notifications WHERE kind = 'texts_error' ORDER BY id").all() as { title: string }[];
    expect(adminNote.length).toBe(2); // автору и Админу
    expect((await erzhan.get("/api/videos/board")).json.counts.errors).toBe(1);

    ai(() => openaiTexts(posts(["facebook"])));
    const r = await erzhan.post(`/api/videos/${id}/texts/retry`);
    expect(r.json.status).toBe("texts_pending");
    await runAll();
    v = (await erzhan.get(`/api/videos/${id}`)).json;
    expect(v).toMatchObject({ status: "awaiting_approval", texts: { textsError: null } });
  });

  it("нет ключа и нет ffmpeg — понятная ошибка", async () => {
    t.audio.result = { ok: false, noAudio: false, reason: "на сервере нет ffmpeg" };
    const id = newVideo("erzhan", ["facebook"]);
    await runAll();
    expect((await erzhan.get(`/api/videos/${id}`)).json.texts.textsError).toBe("Не удалось вытащить звук: на сервере нет ffmpeg");
  });

  it("тексты через Claude: модель из «Модели ИИ», ключ Claude; без ключа — ошибка с подсказкой", async () => {
    await saveSettings((s) => {
      s.models.texts = "claude-haiku-5-5";
    });
    const id = newVideo("erzhan", ["youtube"]);
    ai(() => claudeTexts(posts(["youtube"])));
    await runAll();
    expect((await erzhan.get(`/api/videos/${id}`)).json.texts.textsError).toBe("Не задан ключ Claude (Anthropic) — Настройки → Ключи");

    t.ctx.secrets.write("ANTHROPIC_API_KEY", "sk-ant-test", t.ctx.now());
    await erzhan.post(`/api/videos/${id}/texts/retry`);
    await runAll();
    const v = (await erzhan.get(`/api/videos/${id}`)).json;
    expect(v.status).toBe("awaiting_approval");
    expect(v.texts.items[0]).toMatchObject({ model: "claude-haiku-5-5", title: "Launch X431: Camry за 5 минут" });
    const call = t.fetchCalls.find((c) => c.url.includes("api.anthropic.com"))!;
    expect(call.url).toBe("https://api.anthropic.com/v1/messages");
    const body = JSON.parse(call.init!.body as string);
    expect(body).toMatchObject({ model: "claude-haiku-5-5", output_config: { effort: "low", format: { type: "json_schema" } } });
    const h = call.init!.headers as any;
    expect(new Headers(h).get("authorization")).toBe("Bearer sk-ant-test"); // SDK 1.x шлёт ключ так
    // Расшифровка — всё равно OpenAI
    expect(t.fetchCalls.some((c) => c.url.endsWith("/audio/transcriptions"))).toBe(true);
  });

  it("экран «Ключи»: группа Claude и проверка ключа", async () => {
    reply = (url) => (url.startsWith("https://api.anthropic.com/v1/models") ? { status: 200, body: { data: [], has_more: false, first_id: null, last_id: null } } : { status: 200, body: {} });
    const r = await admin.post("/api/keys/ANTHROPIC_API_KEY", { value: "sk-ant-abc123" });
    expect(r.status).toBe(200);
    const g = (await admin.get("/api/keys")).json.find((x: any) => x.id === "anthropic");
    expect(g).toMatchObject({ title: "ИИ · Claude (Anthropic)", check: { ok: true, message: "работает" } });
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

describe.skipIf(!hasFfmpeg)("звук из Видео настоящим ffmpeg", () => {
  it("со звуком — mp3; без звука — «в Видео нет звука»", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-ff-"));
    const ctx = createCtx(loadConfig({ DATABASE_PATH: ":memory:" }), openDb(":memory:"));
    const withSound = path.join(dir, "a.mov");
    const silent = path.join(dir, "b.mov");
    const lavfi = ["-f", "lavfi", "-i", "testsrc=size=160x90:rate=10:duration=1"];
    execFileSync("ffmpeg", ["-v", "error", ...lavfi, "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-shortest", "-f", "mov", "-y", withSound]);
    execFileSync("ffmpeg", ["-v", "error", ...lavfi, "-f", "mov", "-y", silent]);
    const out = path.join(dir, "out.mp3");
    expect(await ctx.extractAudio(withSound, out, 64)).toEqual({ ok: true });
    expect(fs.statSync(out).size).toBeGreaterThan(1000);
    expect(await ctx.extractAudio(silent, path.join(dir, "out2.mp3"), 64)).toMatchObject({ ok: false, noAudio: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
