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
  searchWords,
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

  it("Темы: не больше 15 слов поиска во включённых, без повторов названий", () => {
    const ideas = clone(defaultSettings().ideas);
    expect(searchWords(ideas.topics)).toBe(5);
    ideas.topics = ideas.topics.map((t) => ({ ...t, kz: t.ru + " kz", en: t.ru + " en" }));
    expect(searchWords(ideas.topics)).toBe(15);
    expect(normalizeSection("ideas", ideas).topics).toHaveLength(5);
    ideas.topics.push({ id: "x", name: "новая", ru: "новая", kz: "", en: "", enabled: true });
    expect(() => normalizeSection("ideas", ideas)).toThrow(/15 слов/);
    ideas.topics.at(-1)!.enabled = false; // выключенная Тема в счёт не идёт
    expect(normalizeSection("ideas", ideas).topics).toHaveLength(6);
    ideas.topics.at(-1)!.name = "чип-тюнинг";
    expect(() => normalizeSection("ideas", ideas)).toThrow(/повторяется/);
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
    expect(s.ideas).toMatchObject({ everyDays: 3, time: "10:00", freshDays: 7, minViews: 10000 });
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
    s.ideas.topics.push({ id: "", name: "ECU tuning", ru: "", kz: "", en: "ECU tuning", enabled: true });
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
    expect(again.ideas.topics.at(-1)).toMatchObject({ name: "ECU tuning", en: "ECU tuning" });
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
