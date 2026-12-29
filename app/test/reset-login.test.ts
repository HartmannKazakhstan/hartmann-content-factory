// Тикет 51 (D): сброс пароля и отзыв доступа гасят начатые входы; гонки со входом по старому паролю.
import { beforeEach, describe, expect, it } from "vitest";
import { AUTH } from "../src/domain/auth.ts";
import { createLink, createLogin, deletePerson, endPersonSessions, forceReset, getPerson, passwordLogin, resetPassword, verifyLoginCode, type PersonRow } from "../src/services/people.ts";
import { ADMIN_TG, Browser, installAdmin, linkIn, makeApp, makeCtx, tokenFrom, type T } from "./helpers.ts";

const OLD = "очень-длинный-пароль";
const NEW = "новый-длинный-пароль";
const META = { ip: "10.0.0.1", userAgent: "Chrome" };

describe("начатый вход и смена пароля (тикет 51)", () => {
  let t: T;
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: PersonRow;
  let boss: PersonRow;

  beforeEach(async () => {
    t = makeCtx();
    app = await makeApp(t);
    await installAdmin(t, app);
    admin = getPerson(t.ctx, 1)!;
    // Второй Админ: он сбрасывает пароль первому.
    const id = Number(t.db.prepare("INSERT INTO people (role, display_name, telegram_id) VALUES ('admin', 'Второй', 5002)").run().lastInsertRowid);
    boss = getPerson(t.ctx, id)!;
  });

  /** Вход начат: пароль верный, код выдан, но ещё не введён. */
  const startLogin = async (b: Browser) => {
    expect((await b.post("/api/auth/login", { login: "timur", password: OLD })).json.needCode).toBe(true);
    return /(\d{6})/.exec(t.telegram.lastTo(ADMIN_TG)!.text)![1]!;
  };
  const resetToken = async () => {
    await new Browser(app).post("/api/auth/forgot", { login: "timur" });
    return tokenFrom(linkIn(t.telegram.lastTo(ADMIN_TG)!.text)!);
  };

  it("после сброса пароля прежний код не пускает", async () => {
    const thief = new Browser(app);
    const code = await startLogin(thief);
    const token = await resetToken();
    expect((await new Browser(app).post("/api/auth/reset", { token, password: NEW })).json.ok).toBe(true);
    expect((await thief.post("/api/auth/code", { code })).status).toBe(410);
    expect((await thief.get("/api/me")).status).toBe(401);
  });

  it("принудительный сброс, «Завершить входы» и «Выйти на всех устройствах» тоже гасят код", async () => {
    const a = new Browser(app);
    let code = await startLogin(a);
    endPersonSessions(t.ctx, boss, admin.id, "10.0.0.2");
    expect((await a.post("/api/auth/code", { code })).status).toBe(410);

    const own = new Browser(app);
    code = await startLogin(own);
    await own.post("/api/auth/code", { code });
    code = await startLogin(a);
    expect((await own.post("/api/sessions/end-all")).json.ok).toBe(true);
    expect((await a.post("/api/auth/code", { code })).status).toBe(410);

    code = await startLogin(a);
    await forceReset(t.ctx, boss, admin.id, "10.0.0.2");
    expect((await a.post("/api/auth/code", { code })).status).toBe(410);
  });

  it("вход другого человека сброс не трогает", async () => {
    const a = new Browser(app);
    const code = await startLogin(a);
    await forceReset(t.ctx, admin, boss.id, "10.0.0.2");
    expect((await a.post("/api/auth/code", { code })).status).toBe(200);
  });

  it("гонка: старый пароль ещё проверяется, а его уже сбросили — кода нет, счётчик ошибок новый", async () => {
    for (let i = 0; i < AUTH.maxFailures - 1; i++) await passwordLogin(t.ctx, "timur", "неверный-пароль", META);
    const login = passwordLogin(t.ctx, "timur", OLD, META); // проверка пароля идёт в фоне
    t.db.exec("DELETE FROM login_failures"); // так делает сброс по ссылке
    const reset = forceReset(t.ctx, boss, admin.id, "10.0.0.2");
    expect(await login).toEqual({ kind: "bad", attemptsLeft: AUTH.maxFailures - 1 });
    await reset;
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM login_challenges WHERE used_at IS NULL").get()).toEqual({ n: 0 });
  });

  it("гонка: ссылку отозвали, пока считался новый пароль, — пароль не меняется", async () => {
    const token = await resetToken();
    const reset = resetPassword(t.ctx, token, NEW, "10.0.0.1");
    const forced = forceReset(t.ctx, boss, admin.id, "10.0.0.2");
    await expect(reset).rejects.toThrow(/Ссылка не действует/);
    await forced;
    expect(getPerson(t.ctx, admin.id)!.password_hash).toBeNull();
  });

  it("гонка: одну ссылку открыли дважды — сработает один раз; удалённому человеку вход не создать", async () => {
    const token = await resetToken();
    const both = await Promise.allSettled([resetPassword(t.ctx, token, NEW, "1"), resetPassword(t.ctx, token, "другой-длинный-пароль", "2")]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);

    const link = createLink(t.ctx, "create_login", { personId: boss.id });
    const created = createLogin(t.ctx, link, "vtoroy", NEW, META);
    deletePerson(t.ctx, admin, boss.id, "10.0.0.2");
    await expect(created).rejects.toThrow(/Ссылка не действует/);
  });

  it("удаление человека гасит начатый вход", async () => {
    const r = await passwordLogin(t.ctx, "timur", OLD, META);
    if (r.kind !== "code") throw new Error(r.kind);
    const code = /(\d{6})/.exec(t.telegram.lastTo(ADMIN_TG)!.text)![1]!;
    deletePerson(t.ctx, boss, admin.id, "10.0.0.2");
    expect(verifyLoginCode(t.ctx, r.challenge, code, META).kind).toBe("expired");
  });
});
