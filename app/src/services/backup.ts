// Резервные копии (тикеты 15, 33): база SQLite + `.env` в один tar, шифрование `age` открытым ключом
// (`/opt/content-factory/backup.pub`; закрытого ключа на сервере нет). Каждую ночь в 03:00 по Астане и по кнопке
// «Сделать сейчас». 7 копий на сервере (`backups/copies/`), 30 — в Telegram у выбранного Админа. Раз в месяц —
// проверка, что последняя копия цела. Файлы Видео не копируются (тикет 15).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { schemaVersion } from "../db/index.ts";
import { fmtLocal } from "../domain/intake.ts";
import { localDayStart, localParts } from "../domain/slots.ts";
import { audit } from "./audit.ts";
import { iso, type Actor, type Ctx } from "./context.ts";
import { UserError, activePeople, actorOf, notifyAdmins, type PersonRow } from "./people.ts";
import { getSection } from "./settings.ts";

export const KEEP_ON_SERVER = 7;
export const KEEP_IN_TELEGRAM = 30;
/** Ночная копия — в 03:00 по Астане (минуты от полуночи). */
export const NIGHT_AT_MIN = 3 * 60;
export const CHECK_EVERY_DAYS = 30;
/** Копия, которая «делается» дольше — оборвалась (служба перезапускалась); замок снимается. */
const STALE_MS = 30 * 60_000;
const DAY_MS = 86_400_000;
const SERVICE: Actor = { id: null, name: "Сервис" };
/** Так начинается любой файл age; дальше — строка получателя X25519 (наш открытый ключ). */
const AGE_MAGIC = "age-encryption.org/v1\n-> X25519 ";

export type BackupRow = {
  id: number;
  kind: "night" | "manual";
  status: "running" | "ok" | "error";
  started_at: string;
  finished_at: string | null;
  file: string | null;
  size: number | null;
  sha256: string | null;
  schema: number | null;
  error: string | null;
  created_by: number | null;
  tg_chat_id: number | null;
  tg_message_id: number | null;
  tg_sent_at: string | null;
  tg_error: string | null;
  tg_deleted_at: string | null;
  removed_at: string | null;
};

export const copiesDir = (ctx: Ctx) => path.join(ctx.config.backupsDir, "copies");

// ---------- tar (ustar): база и .env одним файлом; распаковывается `tar -xf` и на Linux, и на Windows 10+

function tarHeader(name: string, size: number, mode: number, mtime: Date): Buffer {
  const h = Buffer.alloc(512, 0);
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0") + "\0";
  h.write(name, 0, 100, "utf8");
  h.write(oct(mode, 8), 100, "ascii");
  h.write(oct(0, 8), 108, "ascii");
  h.write(oct(0, 8), 116, "ascii");
  h.write(oct(size, 12), 124, "ascii");
  h.write(oct(Math.floor(mtime.getTime() / 1000), 12), 136, "ascii");
  h.write("        ", 148, "ascii"); // место под контрольную сумму считается пробелами
  h.write("0", 156, "ascii");
  h.write("ustar\0", 257, "ascii");
  h.write("00", 263, "ascii");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return h;
}

export type TarEntry = { name: string; file?: string; data?: Buffer; mode?: number };

/** Записать tar потоком: файлы читаются кусками по 1 МБ, в память целиком не попадают. */
export function writeTar(out: string, entries: TarEntry[], mtime: Date): void {
  const fd = fs.openSync(out, "w", 0o600);
  try {
    const chunk = Buffer.alloc(1024 * 1024);
    for (const e of entries) {
      const size = e.data ? e.data.length : fs.statSync(e.file!).size;
      fs.writeSync(fd, tarHeader(e.name, size, e.mode ?? 0o600, mtime));
      if (e.data) fs.writeSync(fd, e.data);
      else {
        const src = fs.openSync(e.file!, "r");
        try {
          let left = size;
          while (left > 0) {
            const n = fs.readSync(src, chunk, 0, Math.min(chunk.length, left), null);
            if (n <= 0) throw new Error(`файл ${e.name} оборвался при чтении`);
            fs.writeSync(fd, chunk, 0, n);
            left -= n;
          }
        } finally {
          fs.closeSync(src);
        }
      }
      const pad = (512 - (size % 512)) % 512;
      if (pad) fs.writeSync(fd, Buffer.alloc(pad));
    }
    fs.writeSync(fd, Buffer.alloc(1024)); // конец архива — два пустых блока
  } finally {
    fs.closeSync(fd);
  }
}

/** Прочитать tar (для автотестов и проверки): имя → содержимое. */
export function readTar(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let off = 0;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const name = h.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(h.subarray(124, 136).toString("ascii").replace(/\0.*$/s, "").trim(), 8);
    out.set(name, buf.subarray(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

// ---------- копия

const sha256 = (file: string) => {
  const h = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const chunk = Buffer.alloc(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) h.update(chunk.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest("hex");
};

const fmtSize = (b: number) => (b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1).replace(".", ",")} МБ` : `${Math.max(1, Math.round(b / 1024))} КБ`);

/** Кому слать копию: выбранный в Настройках Админ (если он ещё Админ), иначе первый Админ. */
export function backupRecipient(ctx: Ctx): PersonRow | null {
  const admins = activePeople(ctx).filter((p) => p.role === "admin");
  const rid = getSection(ctx, "storage").backupRecipientId;
  return admins.find((a) => a.id === rid) ?? admins[0] ?? null;
}

/** Замок между вебом («Сделать сейчас») и работником (ночная): строка «running» в базе. */
function startRow(ctx: Ctx, kind: BackupRow["kind"], by: number | null): number {
  const now = ctx.now();
  ctx.db.exec("BEGIN IMMEDIATE");
  try {
    const running = ctx.db.prepare("SELECT id, started_at FROM backups WHERE status = 'running'").all() as { id: number; started_at: string }[];
    for (const r of running) {
      if (now.getTime() - Date.parse(r.started_at) < STALE_MS) throw new UserError("Копия уже делается — подождите минуту", "busy", 409);
      ctx.db
        .prepare("UPDATE backups SET status = 'error', error = ?, finished_at = ? WHERE id = ?")
        .run("оборвалась: служба перезапускалась во время копии", iso(now), r.id);
    }
    const r = ctx.db
      .prepare("INSERT INTO backups (kind, status, started_at, created_by) VALUES (?, 'running', ?, ?)")
      .run(kind, iso(now), by);
    ctx.db.exec("COMMIT");
    return Number(r.lastInsertRowid);
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
}

function fileNameFor(ctx: Ctx, at: Date): string {
  const l = localParts(at);
  const base = `content-factory-${l.key}-${l.time.replace(":", "")}`;
  let name = `${base}.tar.age`;
  for (let i = 2; fs.existsSync(path.join(copiesDir(ctx), name)); i++) name = `${base}-${i}.tar.age`;
  return name;
}

export type BackupOutcome = { id: number; ok: boolean; error?: string; file?: string; size?: number; telegram: "sent" | "error" | "none"; tgError?: string };

/**
 * Сделать копию: снимок базы (VACUUM INTO — целый, даже пока службы пишут), проверка снимка, tar с `.env`,
 * шифрование age, затем отправка в Telegram и чистка лишних (7 на сервере, 30 в Telegram).
 */
export async function makeBackup(ctx: Ctx, kind: BackupRow["kind"], by: PersonRow | null = null, ip = ""): Promise<BackupOutcome> {
  const id = startRow(ctx, kind, by?.id ?? null);
  const actor = by ? actorOf(by, ip) : SERVICE;
  const dir = copiesDir(ctx);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const at = ctx.now();
  const work = fs.mkdtempSync(path.join(dir, ".work-"));
  let file = "";
  let size = 0;
  try {
    const pub = ctx.config.backupPubKey;
    if (!fs.existsSync(pub)) throw new Error(`нет открытого ключа ${pub}`);
    // 1. Снимок базы — один файл без журнала WAL.
    const dbCopy = path.join(work, "content-factory.db");
    ctx.db.prepare("VACUUM INTO ?").run(dbCopy);
    // 2. Снимок открывается и цел — иначе такая копия не нужна.
    const snap = new DatabaseSync(dbCopy, { readOnly: true });
    let schema: number;
    try {
      const ic = (snap.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
      if (ic !== "ok") throw new Error(`снимок базы повреждён: ${ic}`);
      schema = schemaVersion(snap);
    } finally {
      snap.close();
    }
    // 3. Архив: база, .env и короткая записка.
    const entries: TarEntry[] = [{ name: "content-factory.db", file: dbCopy }];
    const hasEnv = fs.existsSync(ctx.config.envFile);
    if (hasEnv) entries.push({ name: ".env", file: ctx.config.envFile });
    entries.push({
      name: "README.txt",
      mode: 0o644,
      data: Buffer.from(
        `Резервная копия Контент-завода (content.mydash.asia)\n` +
          `Сделана: ${localParts(at).key} ${localParts(at).time} по Астане (${kind === "night" ? "ночная" : "по кнопке «Сделать сейчас»"})\n` +
          `Сборка: ${ctx.config.buildId}, схема базы: ${schema}\n` +
          `Внутри: content-factory.db${hasEnv ? ", .env" : " (без .env — его не было)"}\n` +
          `Как восстановить: app/deploy/RESTORE.md в репозитории hartmann-content-factory.\n`,
        "utf8",
      ),
    });
    const tar = path.join(work, "copy.tar");
    writeTar(tar, entries, at);
    // 4. Шифрование открытым ключом.
    const name = fileNameFor(ctx, at);
    const tmp = path.join(work, name);
    const enc = await ctx.encrypt(tar, tmp, pub);
    if (!enc.ok) throw new Error(enc.reason);
    if (!fs.readFileSync(tmp).subarray(0, AGE_MAGIC.length).equals(Buffer.from(AGE_MAGIC))) throw new Error("зашифрованный файл не похож на age");
    file = path.join(dir, name);
    fs.renameSync(tmp, file);
    fs.chmodSync(file, 0o600);
    size = fs.statSync(file).size;
    ctx.db
      .prepare("UPDATE backups SET status = 'ok', finished_at = ?, file = ?, size = ?, sha256 = ?, schema = ? WHERE id = ?")
      .run(iso(ctx.now()), name, size, sha256(file), schema, id);
  } catch (e) {
    const error = (e as Error).message;
    ctx.db.prepare("UPDATE backups SET status = 'error', finished_at = ?, error = ? WHERE id = ?").run(iso(ctx.now()), error, id);
    audit(ctx, actor, "backup_error", `Резервная копия не сделана: ${error}`);
    await notifyAdmins(ctx, "backup_error", "Резервная копия не сделана", `${error}\nКопию можно сделать в Настройках → «Хранение и копии».`, "⚠️", { ref: String(id) });
    return { id, ok: false, error, telegram: "none" };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }

  const tg = await sendToTelegram(ctx, id, file, at, kind);
  pruneServer(ctx);
  await pruneTelegram(ctx);
  audit(
    ctx,
    actor,
    "backup_done",
    `Резервная копия ${path.basename(file)} (${fmtSize(size)}): ${tg.ok ? `отправлена в Telegram — ${tg.to}` : `в Telegram не ушла — ${tg.error}`}`,
  );
  return { id, ok: true, file: path.basename(file), size, telegram: tg.ok ? "sent" : "error", tgError: tg.ok ? undefined : tg.error };
}

async function sendToTelegram(ctx: Ctx, id: number, file: string, at: Date, kind: BackupRow["kind"]): Promise<{ ok: true; to: string } | { ok: false; error: string }> {
  const who = backupRecipient(ctx);
  let error: string;
  if (!who) error = "нет ни одного Админа";
  else if (who.telegram_id === null) error = `у Админа ${who.display_name} не привязан Telegram`;
  else {
    const caption =
      `🗄 Резервная копия ${fmtLocal(at)} (${kind === "night" ? "ночная" : "по кнопке"})\n` +
      `База и .env, зашифрованы вашим ключом age. Расшифровать на ПК: age -d -i ключ.txt -o копия.tar файл`;
    try {
      const messageId = await ctx.telegram.sendDocument(who.telegram_id, file, path.basename(file), caption);
      ctx.db
        .prepare("UPDATE backups SET tg_chat_id = ?, tg_message_id = ?, tg_sent_at = ?, tg_error = NULL WHERE id = ?")
        .run(who.telegram_id, messageId, iso(ctx.now()), id);
      return { ok: true, to: who.display_name };
    } catch (e) {
      error = `Telegram: ${(e as Error).message}`;
    }
  }
  ctx.db.prepare("UPDATE backups SET tg_error = ? WHERE id = ?").run(error, id);
  await notifyAdmins(
    ctx,
    "backup_error",
    "Резервная копия не ушла в Telegram",
    `Копия сделана и лежит на сервере, но в Telegram не отправлена: ${error}.\nПолучателя можно сменить в Настройках → «Хранение и копии».`,
    "⚠️",
    { ref: String(id) },
  );
  return { ok: false, error };
}

/** На сервере — не больше 7 копий: старые файлы удаляются. Заодно — недоделанные остатки. */
export function pruneServer(ctx: Ctx): number {
  const rows = ctx.db
    .prepare("SELECT id, file FROM backups WHERE status = 'ok' AND removed_at IS NULL ORDER BY id DESC")
    .all() as { id: number; file: string }[];
  let removed = 0;
  for (const r of rows.slice(KEEP_ON_SERVER)) {
    fs.rmSync(path.join(copiesDir(ctx), r.file), { force: true });
    ctx.db.prepare("UPDATE backups SET removed_at = ? WHERE id = ?").run(iso(ctx.now()), r.id);
    removed++;
  }
  const dir = copiesDir(ctx);
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const p = path.join(dir, f);
    // Остатки копии, оборванной перезапуском (сама копия удаляет свою папку в finally).
    if (f.startsWith(".work-") && ctx.now().getTime() - fs.statSync(p).mtimeMs > STALE_MS) fs.rmSync(p, { recursive: true, force: true });
  }
  return removed;
}

/** В Telegram — не больше 30 копий: бот удаляет свои старые сообщения. Не дал Telegram — помечаем и не пробуем снова. */
export async function pruneTelegram(ctx: Ctx): Promise<number> {
  const rows = ctx.db
    .prepare("SELECT id, tg_chat_id, tg_message_id FROM backups WHERE tg_message_id IS NOT NULL AND tg_deleted_at IS NULL ORDER BY id DESC")
    .all() as { id: number; tg_chat_id: number; tg_message_id: number }[];
  let removed = 0;
  for (const r of rows.slice(KEEP_IN_TELEGRAM)) {
    const ok = await ctx.telegram.deleteMessage(r.tg_chat_id, r.tg_message_id);
    ctx.db
      .prepare("UPDATE backups SET tg_deleted_at = ?, tg_error = CASE WHEN ? THEN tg_error ELSE 'Telegram не дал удалить старое сообщение — удалите вручную' END WHERE id = ?")
      .run(iso(ctx.now()), ok ? 1 : 0, r.id);
    if (ok) removed++;
  }
  return removed;
}

// ---------- расписание

/** Пора ли ночной копии: после 03:00 по Астане и сегодня (после 03:00) её ещё не было. Пропущенная — делается при запуске. */
export function nightDue(ctx: Ctx): boolean {
  const now = ctx.now();
  const at = localDayStart(now) + NIGHT_AT_MIN * 60_000;
  if (now.getTime() < at) return false;
  return !ctx.db.prepare("SELECT 1 FROM backups WHERE kind = 'night' AND started_at >= ?").get(iso(new Date(at)));
}

/** Пора ли ежемесячной проверки: проверок не было (и есть что проверять) или последняя — 30+ дней назад. */
export function checkDue(ctx: Ctx): boolean {
  const last = ctx.db.prepare("SELECT checked_at FROM backup_checks ORDER BY id DESC LIMIT 1").get() as { checked_at: string } | undefined;
  if (last) return ctx.now().getTime() - Date.parse(last.checked_at) >= CHECK_EVERY_DAYS * DAY_MS;
  return !!ctx.db.prepare("SELECT 1 FROM backups WHERE status = 'ok'").get();
}

/** Работник раз в минуту: ночная копия, потом (если пора) ежемесячная проверка. */
export async function backupTick(ctx: Ctx): Promise<string[]> {
  const out: string[] = [];
  if (nightDue(ctx)) {
    const r = await makeBackup(ctx, "night");
    out.push(r.ok ? `копия ${r.file}${r.telegram === "sent" ? " → Telegram" : ` (Telegram: ${r.tgError})`}` : `копия не сделана: ${r.error}`);
  }
  if (checkDue(ctx)) {
    const c = await checkBackups(ctx);
    out.push(`проверка копий: ${c.ok ? "цела" : c.detail}`);
  }
  return out;
}

// ---------- ежемесячная проверка

/**
 * Последняя копия на сервере цела: файл на месте, размер и контрольная сумма как при создании, это файл age
 * для нашего ключа. Расшифровать её на сервере нельзя (закрытого ключа нет) — базу проверяли перед шифрованием.
 * Ещё: ночные копии идут (последняя не старше 2 суток) и ушли в Telegram. Итог — Уведомление Админам.
 */
export async function checkBackups(ctx: Ctx, by: PersonRow | null = null, ip = ""): Promise<{ ok: boolean; detail: string }> {
  const now = ctx.now();
  const last = ctx.db
    .prepare("SELECT * FROM backups WHERE status = 'ok' AND removed_at IS NULL ORDER BY id DESC LIMIT 1")
    .get() as BackupRow | undefined;
  const problems: string[] = [];
  let good = "";
  if (!last) problems.push("на сервере нет ни одной копии");
  else {
    const p = path.join(copiesDir(ctx), last.file!);
    if (!fs.existsSync(p)) problems.push(`файла последней копии ${last.file} нет на сервере`);
    else {
      const head = Buffer.alloc(AGE_MAGIC.length);
      const fd = fs.openSync(p, "r");
      fs.readSync(fd, head, 0, head.length, 0);
      fs.closeSync(fd);
      if (fs.statSync(p).size !== last.size || sha256(p) !== last.sha256) problems.push(`копия ${last.file} изменилась после создания (контрольная сумма не совпадает)`);
      else if (!head.equals(Buffer.from(AGE_MAGIC))) problems.push(`копия ${last.file} — не файл age`);
      else good = `последняя копия ${last.file} (${fmtLocal(last.started_at)}) цела: контрольная сумма совпадает, база проверена при создании`;
    }
    if (now.getTime() - Date.parse(last.started_at) > 2 * DAY_MS) problems.push(`последняя копия сделана ${fmtLocal(last.started_at)} — ночные копии не идут`);
    if (!last.tg_sent_at) problems.push(`последняя копия не ушла в Telegram${last.tg_error ? `: ${last.tg_error}` : ""}`);
  }
  const ok = problems.length === 0;
  const onServer = (ctx.db.prepare("SELECT COUNT(*) AS n FROM backups WHERE status = 'ok' AND removed_at IS NULL").get() as { n: number }).n;
  const detail = ok ? `${good[0]!.toUpperCase()}${good.slice(1)}. На сервере копий: ${onServer}.` : problems.join("; ");
  ctx.db.prepare("INSERT INTO backup_checks (checked_at, backup_id, ok, detail) VALUES (?, ?, ?, ?)").run(iso(now), last?.id ?? null, ok ? 1 : 0, detail);
  audit(ctx, by ? actorOf(by, ip) : SERVICE, "backup_check", `Проверка Резервных копий: ${ok ? "в порядке" : "есть проблемы"} — ${detail}`);
  if (ok) await notifyAdmins(ctx, "backup_check_ok", "Проверка Резервных копий: всё в порядке", detail, "✅");
  else await notifyAdmins(ctx, "backup_check_fail", "Проверка Резервных копий: есть проблемы", `${detail}\nПодробности — Настройки → «Хранение и копии».`, "⚠️");
  return { ok, detail };
}

// ---------- для панели

export type BackupView = {
  nightAt: string;
  running: boolean;
  last: { at: string; kind: BackupRow["kind"]; ok: boolean; error: string | null; file: string | null; size: number | null; telegram: boolean; tgError: string | null } | null;
  lastOk: { at: string } | null;
  onServer: number;
  inTelegram: number;
  recipient: string | null;
  check: { at: string; ok: boolean; detail: string } | null;
};

export function backupView(ctx: Ctx): BackupView {
  const last = ctx.db.prepare("SELECT * FROM backups WHERE status != 'running' ORDER BY id DESC LIMIT 1").get() as BackupRow | undefined;
  const lastOk = ctx.db.prepare("SELECT started_at FROM backups WHERE status = 'ok' ORDER BY id DESC LIMIT 1").get() as { started_at: string } | undefined;
  const running = !!ctx.db.prepare("SELECT 1 FROM backups WHERE status = 'running' AND started_at > ?").get(iso(new Date(ctx.now().getTime() - STALE_MS)));
  const n = (sql: string) => (ctx.db.prepare(sql).get() as { n: number }).n;
  const check = ctx.db.prepare("SELECT checked_at, ok, detail FROM backup_checks ORDER BY id DESC LIMIT 1").get() as
    | { checked_at: string; ok: number; detail: string }
    | undefined;
  return {
    nightAt: "03:00",
    running,
    last: last
      ? { at: last.started_at, kind: last.kind, ok: last.status === "ok", error: last.error, file: last.file, size: last.size, telegram: !!last.tg_sent_at, tgError: last.tg_error }
      : null,
    lastOk: lastOk ? { at: lastOk.started_at } : null,
    onServer: n("SELECT COUNT(*) AS n FROM backups WHERE status = 'ok' AND removed_at IS NULL"),
    inTelegram: n("SELECT COUNT(*) AS n FROM backups WHERE tg_message_id IS NOT NULL AND tg_deleted_at IS NULL"),
    recipient: backupRecipient(ctx)?.display_name ?? null,
    check: check ? { at: check.checked_at, ok: check.ok === 1, detail: check.detail } : null,
  };
}
