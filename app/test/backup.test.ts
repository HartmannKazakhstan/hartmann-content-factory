// Часть 9 «Резервные копии и хранение» (тикет 33): ночная копия базы и .env, зашифрованная открытым ключом,
// 7 на сервере и 30 в Telegram, ежемесячная проверка, «Сделать сейчас»; файлы Видео удаляются через N дней,
// запись, ссылки и кадр превью остаются; порог «мало места» — в settings.test.ts.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { backupTick, backupView, checkBackups, copiesDir, makeBackup, nightDue, readTar } from "../src/services/backup.ts";
import { handleUpdate } from "../src/services/bot.ts";
import { listNotifications } from "../src/services/notifications.ts";
import { getPerson } from "../src/services/people.ts";
import { deleteOldVideoFiles } from "../src/services/storage.ts";
import { thumbPath } from "../src/services/thumbs.ts";
import { createVideo, currentFile } from "../src/services/videos.ts";
import { ADMIN_TG, Browser, fakeDecrypt, installAdmin, linkIn, makeApp, makeCtx, startPayload, tokenFrom, type T } from "./helpers.ts";

type App = Awaited<ReturnType<typeof makeApp>>;
const HOUR = 3600_000;
const DAY = 24 * HOUR;

describe("Резервные копии и хранение", () => {
  let t: T;
  let app: App;
  let admin: Browser;
  let adminId: number;

  beforeEach(async () => {
    t = makeCtx({ env: { TELEGRAM_BOT_TOKEN: "123:abc", OPENAI_API_KEY: "sk-секрет" } });
    fs.writeFileSync(t.config.envFile, "TELEGRAM_BOT_TOKEN=123:abc\nOPENAI_API_KEY=sk-секрет\n");
    app = await makeApp(t);
    admin = await installAdmin(t, app);
    adminId = (t.db.prepare("SELECT id FROM people WHERE login = 'timur'").get() as { id: number }).id;
  });

  const docs = () => t.telegram.outbox.filter((m) => m.document);
  const files = () => fs.readdirSync(copiesDir(t.ctx)).filter((f) => f.endsWith(".tar.age"));
  const notes = (kind: string) => listNotifications(t.ctx, getPerson(t.ctx, adminId)!, "all").items.filter((n: any) => n.kind === kind);

  it("1. Копия: база и .env в архиве, зашифрована открытым ключом, пришла в Telegram Админу; база из неё открывается", async () => {
    const r = await makeBackup(t.ctx, "night");
    expect(r).toMatchObject({ ok: true, telegram: "sent" });
    expect(t.encrypt.calls).toEqual([t.config.backupPubKey]);

    const onDisk = fs.readFileSync(path.join(copiesDir(t.ctx), r.file!));
    expect(onDisk.subarray(0, 21).toString()).toBe("age-encryption.org/v1");
    // Секреты не лежат открытым текстом — только в архиве под шифром (у заглушки шифр — заголовок).
    const [doc] = docs();
    expect(doc).toMatchObject({ chatId: ADMIN_TG, document: { name: r.file } });
    expect(doc!.document!.bytes.equals(onDisk)).toBe(true);
    expect(doc!.text).toContain("Резервная копия");

    // «Расшифровали своим ключом на ПК» → tar → база открывается, .env на месте.
    const tar = readTar(fakeDecrypt(doc!.document!.bytes));
    expect([...tar.keys()].sort()).toEqual([".env", "README.txt", "content-factory.db"]);
    expect(tar.get(".env")!.toString()).toContain("OPENAI_API_KEY=sk-секрет");
    const dbFile = path.join(t.dir, "restored.db");
    fs.writeFileSync(dbFile, tar.get("content-factory.db")!);
    const restored = new DatabaseSync(dbFile, { readOnly: true });
    expect((restored.prepare("SELECT display_name FROM people WHERE id = ?").get(adminId) as any).display_name).toBe("Тимур");
    expect((restored.prepare("PRAGMA integrity_check").get() as any).integrity_check).toBe("ok");
    restored.close();

    const v = (await admin.get("/api/settings")).json.backup;
    expect(v).toMatchObject({ onServer: 1, inTelegram: 1, recipient: "Тимур", last: { ok: true, telegram: true } });
    const journal = t.db.prepare("SELECT summary FROM audit_log WHERE action = 'backup_done'").get() as { summary: string };
    expect(journal.summary).toContain("отправлена в Telegram — Тимур");
  });

  it("2. На сервере не больше 7 копий, в Telegram — не больше 30", async () => {
    for (let i = 0; i < 9; i++) {
      await makeBackup(t.ctx, "manual");
      t.advance(HOUR);
    }
    expect(files()).toHaveLength(7);
    expect((await admin.get("/api/settings")).json.backup).toMatchObject({ onServer: 7, inTelegram: 9 });
    for (let i = 0; i < 23; i++) {
      await makeBackup(t.ctx, "manual");
      t.advance(HOUR);
    }
    expect(files()).toHaveLength(7);
    expect(docs().filter((m) => !m.deleted)).toHaveLength(30);
    expect(docs().filter((m) => m.deleted)).toHaveLength(2);
    // Самые старые ушли первыми.
    expect(docs()[0]!.deleted).toBe(true);
    expect(docs().at(-1)!.deleted).toBeFalsy();
  });

  it("3. Ночная — в 03:00 по Астане, один раз за ночь; пропущенная делается при запуске", async () => {
    // Сейчас 14:00 по Астане: сегодняшней ночной копии не было — сделается.
    expect(nightDue(t.ctx)).toBe(true);
    expect(await backupTick(t.ctx)).toEqual([expect.stringContaining("→ Telegram"), "проверка копий: цела"]);
    expect(nightDue(t.ctx)).toBe(false);
    // 02:59 следующей ночи — ещё рано; 03:00 — пора.
    t.advance(DAY - 14 * HOUR + 3 * HOUR - 60_000 - 0); // 02:59
    expect(nightDue(t.ctx)).toBe(false);
    t.advance(60_000);
    expect(nightDue(t.ctx)).toBe(true);
    expect(await backupTick(t.ctx)).toHaveLength(1); // проверка — раз в месяц, не сегодня
    expect(nightDue(t.ctx)).toBe(false);
    expect(docs()).toHaveLength(2);
  });

  it("4. «Сделать сейчас» — только Админ; получатель меняется в Настройках", async () => {
    const inv = await admin.post("/api/invitations", { role: "operator" });
    await handleUpdate(t.ctx, t.telegram.makeUpdate({ id: 7001, first_name: "Ержан" }, `/start ${startPayload(inv.json.link)}`));
    const op = new Browser(app);
    await op.post("/api/auth/create-login", { token: tokenFrom(linkIn(t.telegram.lastTo(7001)!.text)!), login: "erzhan", password: "пароль-erzhan-12345" });
    expect((await op.post("/api/backups/now")).status).toBe(403);

    // Второй Админ — получатель копий.
    const inv2 = await admin.post("/api/invitations", { role: "admin" });
    await handleUpdate(t.ctx, t.telegram.makeUpdate({ id: 6002, first_name: "Алия" }, `/start ${startPayload(inv2.json.link)}`));
    const aliya = (t.db.prepare("SELECT id FROM people WHERE telegram_id = 6002").get() as { id: number }).id;
    const s = (await admin.get("/api/settings")).json.settings;
    expect((await admin.post("/api/settings", { settings: { storage: { ...s.storage, backupRecipientId: aliya } } })).status).toBe(200);

    const r = await admin.post("/api/backups/now");
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ ok: true, telegram: "sent" });
    expect(docs().at(-1)!.chatId).toBe(6002);
    expect(r.json.backup).toMatchObject({ recipient: "Алия", last: { kind: "manual", ok: true } });
  });

  it("5. Сбой: копия не сделана или не ушла в Telegram — Уведомление «Нужно действие», гаснет после удачной", async () => {
    t.encrypt.reason = "на сервере нет программы age";
    const r = await makeBackup(t.ctx, "night");
    expect(r).toMatchObject({ ok: false, error: "на сервере нет программы age" });
    expect(files()).toHaveLength(0);
    expect(notes("backup_error")[0]).toMatchObject({ title: "Резервная копия не сделана", need: true });
    expect(t.telegram.lastTo(ADMIN_TG)!.text).toContain("Резервная копия не сделана");

    t.encrypt.reason = null;
    t.telegram.documentError = "Bad Request: chat not found";
    const r2 = await makeBackup(t.ctx, "manual");
    expect(r2).toMatchObject({ ok: true, telegram: "error" });
    expect(files()).toHaveLength(1);
    expect(notes("backup_error")[0]).toMatchObject({ title: "Резервная копия не ушла в Telegram", need: true });

    t.telegram.documentError = null;
    await makeBackup(t.ctx, "manual");
    expect(notes("backup_error").every((n: any) => !n.need)).toBe(true);
  });

  it("6. Нет открытого ключа — копии нет; две копии разом не делаются", async () => {
    fs.rmSync(t.config.backupPubKey);
    expect(await makeBackup(t.ctx, "manual")).toMatchObject({ ok: false, error: expect.stringContaining("нет открытого ключа") });
    fs.writeFileSync(t.config.backupPubKey, "age1test\n");
    t.db.prepare("INSERT INTO backups (kind, status, started_at) VALUES ('night', 'running', ?)").run(t.ctx.now().toISOString());
    expect((await admin.post("/api/backups/now")).status).toBe(409);
    // Оборванная перезапуском (дольше 30 мин) замок не держит.
    t.advance(31 * 60_000);
    expect((await admin.post("/api/backups/now")).json.result.ok).toBe(true);
  });

  it("7. Проверка раз в месяц: цела — Уведомление; испорченная копия — «есть проблемы»", async () => {
    await makeBackup(t.ctx, "night");
    expect(await checkBackups(t.ctx)).toMatchObject({ ok: true });
    expect(notes("backup_check_ok")).toHaveLength(1);
    t.advance(10 * DAY);
    expect((await backupTick(t.ctx)).some((l) => l.startsWith("проверка"))).toBe(false);
    // Через месяц — снова; а файл кто-то испортил.
    t.advance(20 * DAY);
    await makeBackup(t.ctx, "night");
    const f = path.join(copiesDir(t.ctx), files().sort().at(-1)!);
    fs.appendFileSync(f, "x");
    expect((await backupTick(t.ctx)).at(-1)).toContain("контрольная сумма не совпадает");
    expect(notes("backup_check_fail")[0]).toMatchObject({ need: true });
    expect(backupView(t.ctx).check).toMatchObject({ ok: false }); // вход за 30 дней истёк — смотрим напрямую
  });

  describe("файлы Видео", () => {
    const newVideo = (status: string, statusAgoDays: number) => {
      const file = path.join(t.dir, `${Math.random()}.mov`);
      fs.writeFileSync(file, Buffer.alloc(2 * 1024 * 1024));
      const v = createVideo(t.ctx, getPerson(t.ctx, adminId)!, {
        source: "panel",
        comment: `Видео ${status}`,
        file: { path: file, name: "IMG_1.MOV", size: 2 * 1024 * 1024, probe: { container: "MOV", videoCodec: "HEVC", width: 1080, height: 1920, durationSec: 30 } },
        choice: { platforms: ["youtube"], time: { kind: "now" } },
      });
      const at = new Date(t.ctx.now().getTime() - statusAgoDays * DAY).toISOString();
      t.db.prepare("UPDATE videos SET status = ?, status_at = ? WHERE id = ?").run(status, at, v.id);
      t.db
        .prepare("INSERT INTO publications (video_id, platform, status, scheduled_at, url, created_at, updated_at) VALUES (?, 'youtube', 'published', ?, 'https://youtu.be/x', ?, ?)")
        .run(v.id, at, at, at);
      return v.id;
    };
    const get = (id: number, what: "file" | "thumb") =>
      app.inject({ method: "GET", url: `/api/videos/${id}/${what}`, headers: { "user-agent": admin.userAgent, cookie: Object.entries(admin.cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ") } });

    it("8. Старше срока — файл удалён; запись, ссылки и кадр превью остались; остальные не тронуты", async () => {
      const old = newVideo("completed", 31);
      const young = newVideo("completed", 29);
      const rejected = newVideo("rejected", 40);
      const working = newVideo("approved", 60);
      const oldPath = currentFile(t.ctx, old)!.path;
      expect(fs.existsSync(thumbPath(oldPath))).toBe(false);

      const r = await deleteOldVideoFiles(t.ctx);
      expect(r).toMatchObject({ videos: 2, files: 2, bytes: 4 * 1024 * 1024 });
      expect(fs.existsSync(oldPath)).toBe(false);
      expect(fs.existsSync(thumbPath(oldPath))).toBe(true); // кадр снят перед удалением
      for (const id of [young, working]) expect(fs.existsSync(currentFile(t.ctx, id)!.path)).toBe(true);
      expect(fs.existsSync(currentFile(t.ctx, rejected)!.path)).toBe(false);

      const card = (await admin.get(`/api/videos/${old}`)).json;
      expect(card.files[0].deletedAt).toBeTruthy();
      expect(card.publications.items?.[0]?.url ?? JSON.stringify(card.publications)).toContain("https://youtu.be/x");
      expect((await get(old, "file")).statusCode).toBe(404);
      expect((await get(old, "thumb")).statusCode).toBe(200);
      expect((await admin.get(`/api/videos/${young}`)).json.filesDeleteAt).toBe(
        new Date(t.ctx.now().getTime() + DAY).toISOString(),
      );
      const j = t.db.prepare("SELECT summary FROM audit_log WHERE action = 'video_files_deleted' ORDER BY id").all() as { summary: string }[];
      expect(j[0]!.summary).toContain("по сроку хранения 30 дн.");

      // Повторный проход ничего не трогает; срок 14 дней из Настроек — удаляется и «молодое».
      expect((await deleteOldVideoFiles(t.ctx)).files).toBe(0);
      const s = (await admin.get("/api/settings")).json.settings;
      await admin.post("/api/settings", { settings: { storage: { ...s.storage, deleteAfterDays: 14 } } });
      expect((await deleteOldVideoFiles(t.ctx)).files).toBe(1);
      expect(fs.existsSync(currentFile(t.ctx, working)!.path)).toBe(true);
    });
  });
});
