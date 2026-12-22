// Часть 1 «Основа» (тикет 23): вход, люди, Журнал, Ключи — по критериям приёмки.
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { AUTH, afterFailure, describeDevice, hashPassword, isLocked, verifyPassword } from "../src/domain/auth.ts";
import { parseEnv, setEnvLine } from "../src/domain/keys.ts";
import { audit, cleanupOld } from "../src/services/audit.ts";
import { handleUpdate } from "../src/services/bot.ts";
import { ensureSetupCode } from "../src/services/setup.ts";
import {
  ADMIN_TG,
  Browser,
  installAdmin,
  linkIn,
  loginAdmin,
  makeApp,
  makeCtx,
  startPayload,
  tokenFrom,
  type T,
} from "./helpers.ts";

const journal = (t: T) =>
  (t.db.prepare("SELECT action, summary FROM audit_log ORDER BY id").all() as { action: string; summary: string }[]);

describe("пароли и правила входа", () => {
  it("пароль хранится хешем и проверяется", async () => {
    const h = await hashPassword("правильный-пароль");
    expect(h).not.toContain("правильный");
    expect(await verifyPassword("правильный-пароль", h)).toBe(true);
    expect(await verifyPassword("неправильный", h)).toBe(false);
    expect(await verifyPassword("что-угодно", null)).toBe(false);
  });

  it("5 неверных подряд закрывают логин на 15 минут, потом счёт заново", () => {
    const t0 = new Date("2026-12-21T10:00:00Z");
    let s = null as ReturnType<typeof afterFailure> | null;
    for (let i = 0; i < 4; i++) s = afterFailure(s, t0);
    expect(s!.lockedNow).toBe(false);
    s = afterFailure(s, t0);
    expect(s.lockedNow).toBe(true);
    expect(isLocked(s, new Date(t0.getTime() + 14 * 60_000))).toBe(true);
    const later = new Date(t0.getTime() + AUTH.lockMs + 1);
    expect(isLocked(s, later)).toBe(false);
    expect(afterFailure(s, later)).toMatchObject({ count: 1, lockedNow: false });
  });

  it("устройство из User-Agent", () => {
    expect(describeDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1")).toBe("Safari · iPhone/iPad");
    expect(describeDevice("Mozilla/5.0 (Windows NT 10.0) Chrome/130")).toBe("Chrome · Windows");
  });
});

describe("критерий 1: установка и вход первого Админа с кодом из Telegram", () => {
  let t: T;
  beforeEach(() => {
    t = makeCtx();
  });

  it("без кода установки Админа не создать", async () => {
    const app = await makeApp(t);
    ensureSetupCode(t.ctx);
    const b = new Browser(app);
    const r = await b.post("/api/setup/admin", { setupCode: "угадал", login: "hacker", password: "0123456789ab" });
    expect(r.status).toBe(403);
  });

  it("логин, пароль, привязка Telegram, код из 6 цифр", async () => {
    const app = await makeApp(t);
    const b = await installAdmin(t, app);
    const me = await b.get("/api/me");
    expect(me.json.person).toMatchObject({ role: "admin", login: "timur" });
    // Код установки удаляется после установки, повторно не сработает.
    expect(fs.existsSync(path.join(t.dir, "setup-code.txt"))).toBe(false);
    expect((await new Browser(app).get("/api/setup/state")).json.needed).toBe(false);
    expect(journal(t).map((j) => j.action)).toEqual(expect.arrayContaining(["setup", "telegram_bound", "login"]));
  });

  it("код живёт 5 минут и не подбирается", async () => {
    const app = await makeApp(t);
    await installAdmin(t, app);
    const b = new Browser(app);
    await b.post("/api/auth/login", { login: "timur", password: "очень-длинный-пароль" });
    const code = /(\d{6})/.exec(t.telegram.lastTo(ADMIN_TG)!.text)![1]!;
    const wrong = code === "000000" ? "111111" : "000000";
    expect((await b.post("/api/auth/code", { code: wrong })).json).toMatchObject({ error: "bad_code", attemptsLeft: 4 });
    t.advance(AUTH.codeTtlMs + 1000);
    expect((await b.post("/api/auth/code", { code })).status).toBe(410);
    expect((await b.get("/api/me")).status).toBe(401);
  });

  it("слабый пароль не принимается", async () => {
    const app = await makeApp(t);
    const code = fs.readFileSync(ensureSetupCode(t.ctx)!, "utf8").trim();
    const r = await new Browser(app).post("/api/setup/admin", { setupCode: code, login: "timur", password: "короткий" });
    expect(r.status).toBe(400);
    expect(r.json.message).toMatch(/не короче 10/);
  });
});

describe("критерий 2: подбор пароля", () => {
  it("5 неверных паролей — логин закрыт 15 мин, Админу Уведомление", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    await installAdmin(t, app);
    const b = new Browser(app);
    for (let i = 1; i <= 4; i++) {
      const r = await b.post("/api/auth/login", { login: "timur", password: "неверный-пароль" });
      expect(r.json).toMatchObject({ error: "bad_credentials", attemptsLeft: 5 - i });
    }
    const locked = await b.post("/api/auth/login", { login: "timur", password: "неверный-пароль" });
    expect(locked.status).toBe(429);
    // Даже верный пароль не пускает, пока блок.
    expect((await b.post("/api/auth/login", { login: "timur", password: "очень-длинный-пароль" })).status).toBe(429);
    expect(t.telegram.lastTo(ADMIN_TG)!.text).toMatch(/закрыт на 15 минут/);
    const n = t.db.prepare("SELECT kind FROM notifications").all() as { kind: string }[];
    expect(n).toEqual([{ kind: "login_locked" }]);
    expect(journal(t).some((j) => j.action === "login_locked")).toBe(true);
    t.advance(AUTH.lockMs + 1000);
    expect((await b.post("/api/auth/login", { login: "timur", password: "очень-длинный-пароль" })).json.needCode).toBe(true);
  });
});

describe("критерий 3: Приглашение → Оператор", () => {
  it("ссылка в Telegram, «Создать вход в панель», меню Оператора; второй раз ссылка не действует", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    const admin = await installAdmin(t, app);
    const inv = await admin.post("/api/invitations", { role: "operator" });
    expect(inv.json.link).toMatch(/^https:\/\/t\.me\/\w+\?start=inv_/);

    await handleUpdate(t.ctx, t.telegram.makeUpdate({ id: 7001, first_name: "Ержан" }, `/start ${startPayload(inv.json.link)}`));
    const welcome = linkIn(t.telegram.lastTo(7001)!.text)!;
    expect(welcome).toMatch(/^https:\/\/content\.test\/welcome\?t=/);

    // Повторное открытие той же ссылки другим человеком — отказ.
    await handleUpdate(t.ctx, t.telegram.makeUpdate({ id: 7002, first_name: "Чужой" }, `/start ${startPayload(inv.json.link)}`));
    expect(t.telegram.lastTo(7002)!.text).toMatch(/не действует/);

    const op = new Browser(app, "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile");
    expect((await op.get(`/api/auth/link?t=${tokenFrom(welcome)}`)).json).toMatchObject({ kind: "create_login", name: "Ержан" });
    const r = await op.post("/api/auth/create-login", { token: tokenFrom(welcome), login: "Erzhan", password: "пароль-ержана-1" });
    expect(r.json.person).toMatchObject({ role: "operator", login: "erzhan", publishMode: "after_approval" });
    // Оператор не видит админских экранов.
    expect((await op.get("/api/keys")).status).toBe(403);
    expect((await op.get("/api/journal")).status).toBe(403);
    expect((await op.get("/api/people")).status).toBe(403);
    // Оператор входит без кода из Telegram.
    const again = new Browser(app);
    expect((await again.post("/api/auth/login", { login: "erzhan", password: "пароль-ержана-1" })).json.ok).toBe(true);
    expect(journal(t).map((j) => j.action)).toEqual(expect.arrayContaining(["invite_created", "invite_accepted", "login_created"]));
  });

  it("Админ удаляет Оператора — входы завершены", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    const admin = await installAdmin(t, app);
    const inv = await admin.post("/api/invitations", { role: "operator" });
    await handleUpdate(t.ctx, t.telegram.makeUpdate({ id: 7001, first_name: "Айдар" }, `/start ${startPayload(inv.json.link)}`));
    const op = new Browser(app);
    await op.post("/api/auth/create-login", { token: tokenFrom(linkIn(t.telegram.lastTo(7001)!.text)!), login: "aidar", password: "пароль-айдара-1" });
    const people = (await admin.get("/api/people")).json.people as { id: number; login: string }[];
    const aidar = people.find((p) => p.login === "aidar")!;
    expect((await admin.post(`/api/people/${aidar.id}/delete`)).json.ok).toBe(true);
    expect((await op.get("/api/me")).status).toBe(401);
    const meId = people.find((p) => p.login === "timur")!.id;
    expect((await admin.post(`/api/people/${meId}/delete`)).status).toBe(400);
  });
});

describe("критерий 4: сброс пароля ссылкой от бота", () => {
  it("«Забыли пароль?» → ссылка 15 мин → новый пароль, старые входы завершены", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    const pc = await installAdmin(t, app);
    const phone = new Browser(app, "Mozilla/5.0 (iPhone) Safari/604.1");
    await loginAdmin(t, phone);

    await new Browser(app).post("/api/auth/forgot", { login: "timur" });
    const link = linkIn(t.telegram.lastTo(ADMIN_TG)!.text)!;
    expect(link).toMatch(/\/reset\?t=/);
    const r = await new Browser(app).post("/api/auth/reset", { token: tokenFrom(link), password: "новый-длинный-пароль" });
    expect(r.json.ok).toBe(true);
    expect((await pc.get("/api/me")).status).toBe(401);
    expect((await phone.get("/api/me")).status).toBe(401);
    // Ссылка одноразовая, старый пароль не подходит.
    expect((await new Browser(app).post("/api/auth/reset", { token: tokenFrom(link), password: "ещё-один-пароль" })).status).toBe(410);
    expect((await new Browser(app).post("/api/auth/login", { login: "timur", password: "очень-длинный-пароль" })).status).toBe(401);
    await loginAdmin(t, new Browser(app), "новый-длинный-пароль");
  });

  it("ссылка сброса живёт 15 минут", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    await installAdmin(t, app);
    await new Browser(app).post("/api/auth/forgot", { login: "timur" });
    const link = linkIn(t.telegram.lastTo(ADMIN_TG)!.text)!;
    t.advance(AUTH.resetTtlMs + 1000);
    expect((await new Browser(app).post("/api/auth/reset", { token: tokenFrom(link), password: "новый-длинный-пароль" })).status).toBe(410);
  });

  it("принудительный сброс Админом: пароль не работает, бот шлёт ссылку", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    const admin = await installAdmin(t, app);
    const inv = await admin.post("/api/invitations", { role: "operator" });
    await handleUpdate(t.ctx, t.telegram.makeUpdate({ id: 7001, first_name: "Ержан" }, `/start ${startPayload(inv.json.link)}`));
    const op = new Browser(app);
    await op.post("/api/auth/create-login", { token: tokenFrom(linkIn(t.telegram.lastTo(7001)!.text)!), login: "erzhan", password: "пароль-ержана-1" });
    const id = ((await admin.get("/api/people")).json.people as any[]).find((p) => p.login === "erzhan").id;
    expect((await admin.post(`/api/people/${id}/reset-password`)).json.sent).toBe(true);
    expect((await op.get("/api/me")).status).toBe(401);
    expect((await new Browser(app).post("/api/auth/login", { login: "erzhan", password: "пароль-ержана-1" })).status).toBe(401);
    expect(t.telegram.lastTo(7001)!.text).toMatch(/сбросил ваш пароль[\s\S]*\/reset\?t=/);
  });
});

describe("критерий 5: «Мои входы» и «Выйти на всех устройствах»", () => {
  it("выход везде завершает вход на телефоне; срок 30 дней скользящий", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    const pc = await installAdmin(t, app);
    const phone = new Browser(app, "Mozilla/5.0 (iPhone) Safari/604.1");
    await loginAdmin(t, phone);
    const list = (await pc.get("/api/sessions")).json as { device: string; current: boolean }[];
    expect(list).toHaveLength(2);
    expect(list.find((s) => s.current)!.device).toBe("Chrome · Windows");

    // 29 дней без захода — ещё действует и продлевается; потом 31 день тишины — истёк.
    for (let i = 0; i < 2; i++) {
      t.advance(29 * 24 * 3600_000);
      expect((await phone.get("/api/me")).status).toBe(200);
      expect((await pc.get("/api/me")).status).toBe(200);
    }

    expect((await pc.post("/api/sessions/end-all")).json.ended).toBe(2);
    expect((await phone.get("/api/me")).status).toBe(401);
    expect((await pc.get("/api/me")).status).toBe(401);
    expect(journal(t).some((j) => j.action === "logout_everywhere")).toBe(true);
  });

  it("вход истекает через 30 дней без захода", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    const pc = await installAdmin(t, app);
    t.advance(AUTH.sessionMs + 1000);
    expect((await pc.get("/api/me")).status).toBe(401);
  });
});

describe("критерий 6: экран «Ключи»", () => {
  it("значение сохраняется в .env с копией, не показывается, «Проверить» отвечает", async () => {
    const t = makeCtx({
      fetchReply: (url) =>
        url.includes("openai")
          ? { status: 401, body: { error: { message: "Incorrect API key provided" } } }
          : { status: 200, body: {} },
    });
    fs.writeFileSync(t.config.envFile, "PORT=3100\n", { mode: 0o600 });
    const app = await makeApp(t);
    const admin = await installAdmin(t, app);

    const secret = "sk-test-abcdefghijklmnopqrstuvwxyz";
    const save = await admin.post("/api/keys/OPENAI_API_KEY", { value: secret });
    expect(save.json.check).toMatchObject({ ok: false, message: "ошибка: Incorrect API key provided" });
    const env = fs.readFileSync(t.config.envFile, "utf8");
    expect(parseEnv(env)).toMatchObject({ PORT: "3100", OPENAI_API_KEY: secret });
    // Перед записью — копия прежнего .env.
    const backups = fs.readdirSync(path.join(t.config.backupsDir, "env"));
    expect(backups).toHaveLength(1); // одна запись — одна копия
    expect(fs.readFileSync(path.join(t.config.backupsDir, "env", backups[0]!), "utf8")).toBe("PORT=3100\n");

    const keys = await admin.get("/api/keys");
    expect(JSON.stringify(keys.json)).not.toContain(secret);
    const ai = keys.json.find((g: any) => g.id === "ai");
    expect(ai.keys[0]).toMatchObject({ name: "OPENAI_API_KEY", isSet: true, setBy: "Тимур" });

    // Проверка уходит с ключом; ответ «работает» / «ошибка».
    expect(t.fetchCalls.at(-1)!.url).toBe("https://api.openai.com/v1/models");
    await admin.post("/api/keys/TELEGRAM_BOT_TOKEN", { value: "123456:ABCdefGHIjklMNOpqrSTUvwxYZ0123456789" });
    const check = await admin.post("/api/keys/check/telegram");
    expect(check.json.ok).toBe(true);
    expect(check.json.message).toMatch(/^работает/);
    expect((await admin.post("/api/keys/check/meta")).json).toMatchObject({ ok: false, message: expect.stringMatching(/^не задан/) });

    // Удаления нет; мусор в значении не пишется.
    expect((await admin.post("/api/keys/OPENAI_API_KEY", { value: "a b" })).status).toBe(400);
    expect((await admin.post("/api/keys/NOT_A_KEY", { value: "x" })).status).toBe(400);

    const j = journal(t);
    expect(j.find((e) => e.action === "key_saved")!.summary).toContain("OPENAI_API_KEY");
    expect(j.every((e) => !e.summary.includes(secret))).toBe(true);
  });

  it("после api_id и api_hash перезапускается Bot API (если задана команда)", async () => {
    const t = makeCtx();
    t.config.botRestartCmd = "sudo systemctl restart telegram-bot-api";
    const app = await makeApp(t);
    const admin = await installAdmin(t, app);
    await admin.post("/api/keys/TELEGRAM_API_ID", { value: "1234567" });
    expect(t.commands).toEqual([]);
    await admin.post("/api/keys/TELEGRAM_API_HASH", { value: "0123456789abcdef0123456789abcdef" });
    expect(t.commands).toEqual(["sudo systemctl restart telegram-bot-api"]);
  });

  it(".env: строка заменяется, остальное не трогается", () => {
    expect(setEnvLine("A=1\nB=2\n", "B", "3")).toBe("A=1\nB=3\n");
    expect(setEnvLine("A=1", "C", "x")).toBe("A=1\nC=x\n");
    expect(setEnvLine("", "C", "x")).toBe("C=x\n");
  });
});

describe("критерий 7: Журнал действий", () => {
  it("виден только Админу, хранится год", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    const admin = await installAdmin(t, app);
    const rows = (await admin.get("/api/journal")).json as { actorName: string; summary: string }[];
    expect(rows[0]!.summary).toMatch(/Вход в панель/);
    expect((await new Browser(app).get("/api/journal")).status).toBe(401);
    expect((await admin.get("/api/journal?q=Установка")).json).toHaveLength(1);

    audit(t.ctx, { id: null, name: "Сервис" }, "old", "старая запись");
    t.advance(366 * 24 * 3600_000);
    audit(t.ctx, { id: null, name: "Сервис" }, "new", "свежая запись");
    cleanupOld(t.ctx);
    const left = t.db.prepare("SELECT action FROM audit_log").all() as { action: string }[];
    expect(left).toEqual([{ action: "new" }]);
  });
});

describe("защита запросов", () => {
  it("меняющий запрос с чужого сайта отклоняется", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { "content-type": "application/json", origin: "https://evil.example", host: "content.test" },
      payload: "{}",
    });
    expect(r.statusCode).toBe(403);
    const form = await app.inject({ method: "POST", url: "/api/auth/forgot", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "login=x" });
    expect(form.statusCode).toBe(415);
  });

  it("адрес с точкой в конце («content.test.») — свой сайт, не bad_origin", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { "content-type": "application/json", origin: "https://content.test.", host: "content.test" },
      payload: JSON.stringify({ login: "nobody", password: "x" }),
    });
    expect(r.statusCode).not.toBe(403);
  });
});
