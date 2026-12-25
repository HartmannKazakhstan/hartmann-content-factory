// Часть 2 «Настройки» (тикет 26): по критериям приёмки.
import { beforeEach, describe, expect, it } from "vitest";
import { wantsTelegram } from "../src/domain/notify.ts";
import {
  SettingsError,
  defaultSettings,
  diffAll,
  normalizeHashtags,
  normalizeSection,
  normalizeTime,
  mergeDefaults,
  searchQueries,
} from "../src/domain/settings.ts";
import { handleUpdate } from "../src/services/bot.ts";
import { workerChecks, type Probe } from "../src/services/monitor.ts";
import { notifyAdmins } from "../src/services/people.ts";
import { ADMIN_TG, Browser, installAdmin, linkIn, makeApp, makeCtx, startPayload, tokenFrom, type T } from "./helpers.ts";

const clone = <X>(x: X): X => JSON.parse(JSON.stringify(x));
const journal = (t: T) =>
  (t.db.prepare("SELECT action, summary FROM audit_log ORDER BY id").all() as { action: string; summary: string }[]);

/** Оператор по Приглашению: бот → «Создать вход» → логин и пароль. */
async function addOperator(t: T, app: Awaited<ReturnType<typeof makeApp>>, admin: Browser, tg = 7001, login = "erzhan") {
  const inv = await admin.post("/api/invitations", { role: "operator" });
  await handleUpdate(t.ctx, t.telegram.makeUpdate({ id: tg, first_name: "Ержан" }, `/start ${startPayload(inv.json.link)}`));
  const link = linkIn(t.telegram.lastTo(tg)!.text)!;
  const b = new Browser(app);
  const r = await b.post("/api/auth/create-login", { token: tokenFrom(link), login, password: "пароль-оператора-1" });
  if (r.status !== 200) throw new Error(JSON.stringify(r.json));
  return b;
}

describe("правила настроек", () => {
  it("время и хештеги приводятся к одному виду", () => {
    expect(normalizeTime("9:05")).toBe("09:05");
    expect(normalizeTime(" 19.30 ")).toBe("19:30");
    expect(() => normalizeTime("25:00")).toThrow(SettingsError);
    expect(normalizeHashtags("hartmannkz, #Чиптюнинг #hartmannKZ")).toEqual(["#hartmannkz", "#Чиптюнинг"]);
    expect(() => normalizeHashtags("#плохой-тег")).toThrow(/только буквы/);
  });

  it("Слоты: без повторов, по возрастанию; TikTok — только через Buffer", () => {
    const p = clone(defaultSettings().platforms);
    p.instagram.slots = ["19:00", "12:00", "12:00"];
    expect(normalizeSection("platforms", p).instagram.slots).toEqual(["12:00", "19:00"]);
    expect(normalizeSection("platforms", p).tiktok.method).toBe("buffer");
    p.tiktok.method = "direct";
    expect(() => normalizeSection("platforms", p)).toThrow(/TikTok, способ/);
  });

  it("Темы по умолчанию: 8 направлений пользователя включены, прежние 5 выключены, но целы", () => {
    const { topics } = defaultSettings().ideas;
    expect(topics.filter((t) => t.enabled).map((t) => t.tags.length)).toEqual([11, 9, 9, 7, 9, 12, 9, 6]);
    expect(topics.filter((t) => t.enabled).flatMap((t) => t.phrases).sort()).toEqual(
      ["if tools could talk", "mechanic POV", "mechanic comedy skit", "mechanic vs customer", "old school vs modern mechanic", "types of mechanics"]);
    expect(topics.filter((t) => !t.enabled).map((t) => t.kz)).toEqual(["көлікке чип тюнинг", "көлік диагностикасы", "автосервис жабдықтары", "ЭБУ жөндеу", "автосервис бизнесі"]);
  });

  it("Темы: фразы, слова и хештеги вместе — не больше лимита из Настроек, без повторов названий", () => {
    const ideas = clone(defaultSettings().ideas);
    expect(searchQueries(ideas.topics)).toBe(78); // выключенные Темы в счёт не идут
    expect(normalizeSection("ideas", ideas)).toEqual(ideas);
    ideas.maxQueries = 78;
    ideas.topics.push({ id: "x", name: "новая", phrases: [], ru: "новая", kz: "", en: "", tags: [], enabled: true });
    expect(() => normalizeSection("ideas", ideas)).toThrow(/не больше 78 фраз, слов и хештегов/);
    ideas.maxQueries = 79; // лимит — настройка
    expect(normalizeSection("ideas", ideas).topics).toHaveLength(14);
    ideas.maxQueries = 78;
    const last = ideas.topics.at(-1)!;
    last.enabled = false;
    last.tags = Array.from({ length: 16 }, (_, i) => `#т${i}`);
    expect(() => normalizeSection("ideas", ideas)).toThrow(/не больше 15 хештегов/);
    last.tags = "один, #два" as unknown as string[];
    last.phrases = "Mechanic POV, types of mechanics,, mechanic pov" as unknown as string[];
    expect(normalizeSection("ideas", ideas).topics.at(-1)).toMatchObject({ tags: ["#один", "#два"], phrases: ["Mechanic POV", "types of mechanics"] });
    expect(searchQueries([{ ...last, enabled: true }])).toBe(6); // черновик: строки до сохранения (RU + 3 фразы + 2 хештега)
    last.phrases = Array.from({ length: 11 }, (_, i) => `ф${i}`);
    expect(() => normalizeSection("ideas", ideas)).toThrow(/не больше 10/);
    last.phrases = [];
    last.name = "чип-тюнинг";
    expect(() => normalizeSection("ideas", ideas)).toThrow(/повторяется/);
  });

  it("Подборка: только известные сборщики, предел суммы — деньги", () => {
    const ideas = clone(defaultSettings().ideas);
    ideas.actorTiktok = "кто-то/что-то";
    expect(() => normalizeSection("ideas", ideas)).toThrow(/Сборщик TikTok/);
    ideas.actorTiktok = "apidojo/tiktok-scraper"; // переход на платный тариф — только настройка
    ideas.runCapInstagramUsd = "0,25" as unknown as number;
    expect(normalizeSection("ideas", ideas)).toMatchObject({ actorTiktok: "apidojo/tiktok-scraper", runCapInstagramUsd: 0.25 });
    ideas.runCapInstagramUsd = 0;
    expect(() => normalizeSection("ideas", ideas)).toThrow(/Предел суммы запуска Instagram/);
  });

  it("Подборка, сохранённая до тикета 40: 8 направлений добавляются, прежние Темы выключены, но целы, выбор Админа цел", () => {
    const topic = (id: string, name: string, kz = "") => ({ id, name, ru: name, kz, en: "", enabled: true });
    const old = {
      everyDays: 7, perWord: 20, youtubeFallback: false, actorTiktok: "apidojo/tiktok-scraper", actorInstagram: "apidojo/instagram-scraper",
      topics: [topic("t1", "чип-тюнинг", "моё слово"), topic("t2", "своя Тема"), topic("x", "ещё одна")],
    };
    const s = mergeDefaults("ideas", old);
    expect(s).toMatchObject({ everyDays: 7, perWord: 10, youtube: true, actorTiktok: "xmolodtsov/tiktok-search-scraper", actorInstagram: "seemuapps/instagram-keyword-posts-scraper" });
    const directions = defaultSettings().ideas.topics.filter((t) => t.enabled);
    expect(s.topics.slice(0, 8)).toEqual(directions);
    expect(s.topics.slice(8)).toMatchObject([
      { name: "чип-тюнинг", ru: "чип-тюнинг", kz: "моё слово", en: "chip tuning", tags: ["#чиптюнинг", "#chiptuning", "#stage1"], enabled: false },
      { name: "своя Тема", kz: "", en: "", tags: [], enabled: true }, // переименованная — уже своя: не трогаем
      { name: "ещё одна", enabled: true },
    ]);
    expect(normalizeSection("ideas", s)).toEqual(s);
    // Сохранили в новом виде — дальше всё решает Админ: удалённое направление не возвращается, пустые хештеги остаются пустыми.
    s.topics = s.topics.slice(1);
    s.topics[0]!.tags = ["#своё"];
    expect(mergeDefaults("ideas", clone(s)).topics).toEqual(s.topics);
  });

  it("Подборка с пятнадцатью своими Темами: направления добавились, раздел сохраняется", () => {
    const topics = Array.from({ length: 15 }, (_, i) => ({ id: `s${i}`, name: `Своя ${i}`, ru: "а", kz: "б", en: "в", enabled: true }));
    const s = mergeDefaults("ideas", { topics });
    expect(s.topics).toHaveLength(23);
    expect(s.maxQueries).toBe(123);
    expect(normalizeSection("ideas", s)).toEqual(s);
  });

  it("отличия описываются человеческими словами", () => {
    const a = defaultSettings();
    const b = clone(a);
    b.platforms.instagram.language = "both";
    b.report.viralFactor = 3;
    b.ideas.topics = b.ideas.topics.filter((t) => t.id !== "t5");
    expect(diffAll(a, b).map((c) => `${c.label}: ${c.from} → ${c.to}`)).toEqual([
      "Instagram — язык: Русский → Оба",
      "Порог «Залетело»: ×2 → ×3",
      "Тема «автосервис как бизнес»: была → удалена",
    ]);
  });
});

describe("критерии 1 и 3: вкладки сохраняют значения, каждое изменение — в Журнале", () => {
  let t: T;
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: Browser;
  beforeEach(async () => {
    t = makeCtx();
    app = await makeApp(t);
    admin = await installAdmin(t, app);
  });

  it("по умолчанию — значения из тикетов 09, 18, 19, 06", async () => {
    const r = await admin.get("/api/settings");
    expect(r.status).toBe(200);
    const s = r.json.settings;
    expect(s.platforms.youtube).toMatchObject({ enabled: true, language: "ru", slots: [] });
    expect(s.report).toMatchObject({ daily: { enabled: true, time: "09:00" }, weekly: { weekday: 1 }, viralFactor: 2 });
    expect(s.ideas).toMatchObject({ everyDays: 3, time: "10:00", freshDays: 7, minViews: 10000, perWord: 10, queriesTiktok: 20, queriesInstagram: 10 });
    expect(s.models).toEqual({ transcribe: "gpt-transcribe", texts: "claude-opus-5-6", report: "claude-opus-5-6", ideas: "claude-fable-5-2", scenarios: "claude-fable-5-2", notes: "claude-sonnet-5-6", claudeCapUsd: 30 });
    expect(s.storage).toMatchObject({ deleteAfterDays: 30, lowDiskGb: 5 });
    expect(r.json.admins).toHaveLength(1);
  });

  it("все разделы сохраняются и читаются заново (как после перезагрузки)", async () => {
    const s = (await admin.get("/api/settings")).json.settings;
    s.platforms.instagram = { ...s.platforms.instagram, enabled: false, slots: ["19:00", "12:00"], language: "both",
      instruction: "Коротко", hashtags: "#hartmannkz оборудование", signature: "Hartmann Kazakhstan" };
    s.report.weekly = { enabled: false, time: "08:15", weekday: 2 };
    s.report.viralFactor = 1.5;
    s.ideas.everyDays = 7;
    s.ideas.minViews = "20 000";
    s.ideas.topics[4].enabled = false;
    s.ideas.topics.push({ id: "", name: "ECU tuning", ru: "", kz: "", en: "ECU tuning", tags: "#ecu", enabled: true });
    s.models.texts = "gpt-6.2-sol";
    s.storage = { deleteAfterDays: 90, lowDiskGb: 5, backupRecipientId: 1 };
    const save = await admin.post("/api/settings", { settings: s });
    expect(save.status).toBe(200);
    expect(save.json.changes).toBeGreaterThanOrEqual(14);

    const again = (await admin.get("/api/settings")).json.settings;
    expect(again.platforms.instagram).toMatchObject({ enabled: false, slots: ["12:00", "19:00"], language: "both",
      hashtags: ["#hartmannkz", "#оборудование"], signature: "Hartmann Kazakhstan" });
    expect(again.report).toMatchObject({ weekly: { enabled: false, time: "08:15", weekday: 2 }, viralFactor: 1.5 });
    expect(again.ideas.minViews).toBe(20000);
    expect(again.ideas.topics.at(-1)).toMatchObject({ name: "ECU tuning", en: "ECU tuning", tags: ["#ecu"] });
    expect(again.models.texts).toBe("gpt-6.2-sol");
    expect(again.storage).toEqual({ deleteAfterDays: 90, lowDiskGb: 5, maxUploadMb: 2000, backupRecipientId: 1 });

    const j = journal(t).filter((e) => e.action === "settings").map((e) => e.summary);
    expect(j).toContain("Настройки · Instagram — включена: вкл → выкл");
    expect(j).toContain("Настройки · Instagram — Слоты: нет → 12:00 19:00");
    expect(j).toContain("Настройки · Недельный Отчёт — день: Понедельник → Вторник");
    expect(j).toContain("Настройки · Модель: Тексты публикации: claude-opus-5-6 → gpt-6.2-sol");
    expect(j).toContain("Настройки · Куда присылать копии: первому Админу → Тимур");
    expect(j.some((l) => l.startsWith("Настройки · Тема «ECU tuning»: нет → добавлена"))).toBe(true);
    expect(j).toHaveLength(save.json.changes);

    // Повторное сохранение без изменений Журнал не засоряет.
    const n = journal(t).length;
    expect((await admin.post("/api/settings", { settings: again })).json.changes).toBe(0);
    expect(journal(t)).toHaveLength(n);
  });

  it("ошибка в одном разделе — не сохраняется ничего", async () => {
    const s = (await admin.get("/api/settings")).json.settings;
    s.models.texts = "gpt-6.2-sol";
    s.report.daily.time = "31:99";
    const r = await admin.post("/api/settings", { settings: s });
    expect(r.status).toBe(400);
    expect(r.json.message).toMatch(/Дневной Отчёт/);
    expect((await admin.get("/api/settings")).json.settings.models.texts).toBe("claude-opus-5-6");
    expect(journal(t).filter((e) => e.action === "settings")).toHaveLength(0);
  });

  it("копии — только Админу", async () => {
    const s = (await admin.get("/api/settings")).json.settings;
    s.storage.backupRecipientId = 999;
    expect((await admin.post("/api/settings", { settings: { storage: s.storage } })).status).toBe(400);
  });

  it("порог «мало места» из настроек доходит до мониторинга", async () => {
    const probe: Probe = {
      serviceState: async () => "active",
      redisPing: async () => true,
      httpStatus: async () => 200,
      memory: () => ({ availableMb: 900, swapUsedMb: 0 }),
      disk: () => ({ freeGb: 6, freePct: 40 }),
    };
    const disk = async () => (await workerChecks(t.ctx, probe)).find((c) => c.id === "disk")!;
    expect((await disk()).ok).toBe(true); // по умолчанию порог 5 ГБ (тикет 33)
    await admin.post("/api/settings", { settings: { storage: { deleteAfterDays: 30, lowDiskGb: 8, backupRecipientId: null } } });
    expect(await disk()).toMatchObject({ ok: false, detail: expect.stringContaining("≥ 8 ГБ") });
  });

  it("«Мои уведомления»: галочки сохраняются, в Журнале, Telegram — только по галочке", async () => {
    const v = await admin.get("/api/me/notify");
    expect(v.json.events.map((e: { id: string }) => e.id)).toContain("approval_waiting");
    expect(v.json.events.every((e: { telegram: boolean }) => e.telegram)).toBe(true);

    expect((await admin.post("/api/me/notify", { prefs: { server: false } })).status).toBe(200);
    expect((await admin.get("/api/me/notify")).json.events.find((e: { id: string }) => e.id === "server").telegram).toBe(false);
    expect(journal(t).at(-1)!.summary).toBe("Мои уведомления · Сбой и восстановление сервера: Telegram выкл");

    const before = t.telegram.outbox.filter((m) => m.chatId === ADMIN_TG).length;
    await notifyAdmins(t.ctx, "monitor_fail", "Сбой на сервере: Redis", "не отвечает");
    expect(t.telegram.outbox.filter((m) => m.chatId === ADMIN_TG)).toHaveLength(before); // в Telegram — нет
    const inPanel = t.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'monitor_fail'").get() as { n: number };
    expect(inPanel.n).toBe(1); // в панели — всегда
    await notifyAdmins(t.ctx, "login_locked", "Вход закрыт", "…");
    expect(t.telegram.outbox.filter((m) => m.chatId === ADMIN_TG)).toHaveLength(before + 1);

    expect((await admin.post("/api/me/notify", { prefs: { чужое: true } })).status).toBe(400);
    expect(wantsTelegram("admin", null, "неизвестный_вид")).toBe(true);
  });
});

describe("критерии 2 и 4: Режим публикации; Оператор Настроек не видит", () => {
  let t: T;
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: Browser;
  let op: Browser;
  beforeEach(async () => {
    t = makeCtx();
    app = await makeApp(t);
    admin = await installAdmin(t, app);
    op = await addOperator(t, app, admin);
  });

  it("новый Оператор — «после Одобрения», Режим переключается и пишется в Журнал", async () => {
    const p = (await admin.get("/api/people")).json.people.find((x: { role: string }) => x.role === "operator");
    expect(p.publishMode).toBe("after_approval");
    expect((await admin.post(`/api/people/${p.id}/publish-mode`, { mode: "immediate" })).status).toBe(200);
    expect((await admin.get("/api/people")).json.people.find((x: { id: number }) => x.id === p.id).publishMode).toBe("immediate");
    expect(journal(t).at(-1)!.summary).toBe("Режим публикации Ержан: «сразу»");
  });

  it("Оператору раздел Настроек закрыт, свои уведомления — можно", async () => {
    expect((await op.get("/api/settings")).status).toBe(403);
    expect((await op.post("/api/settings", { settings: { models: defaultSettings().models } })).status).toBe(403);
    expect((await op.get("/api/people")).status).toBe(403);
    const mine = await op.get("/api/me/notify");
    expect(mine.status).toBe(200);
    const ids = mine.json.events.map((e: { id: string }) => e.id);
    expect(ids).toEqual(["texts_ready", "decision", "published", "errors", "note_soon"]);
    expect((await op.post("/api/me/notify", { prefs: { published: false } })).status).toBe(200);
    expect((await op.post("/api/me/notify", { prefs: { server: false } })).status).toBe(400); // событие Админа
  });
});
