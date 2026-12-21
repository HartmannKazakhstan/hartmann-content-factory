// Установка: пока нет первого Админа, страница /setup требует одноразовый код из файла на сервере.
// Так первого Админа может создать только тот, у кого есть доступ к серверу.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "./context.ts";
import { setupDone } from "./people.ts";

export function setupCodeFile(ctx: Ctx): string {
  return path.join(ctx.config.dataDir, "setup-code.txt");
}

/** Создаёт код установки, если установка не завершена и кода ещё нет. Возвращает путь к файлу или null. */
export function ensureSetupCode(ctx: Ctx): string | null {
  const file = setupCodeFile(ctx);
  if (setupDone(ctx)) {
    if (fs.existsSync(file)) fs.rmSync(file);
    return null;
  }
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const code = crypto.randomBytes(9).toString("base64url");
    fs.writeFileSync(file, code + "\n", { mode: 0o600 });
  }
  return file;
}

export function checkSetupCode(ctx: Ctx, code: string): boolean {
  const file = setupCodeFile(ctx);
  if (!fs.existsSync(file)) return false;
  const expected = Buffer.from(fs.readFileSync(file, "utf8").trim());
  const got = Buffer.from(code.trim());
  return expected.length === got.length && crypto.timingSafeEqual(expected, got);
}

export function finishSetupIfDone(ctx: Ctx): void {
  if (setupDone(ctx)) {
    const file = setupCodeFile(ctx);
    if (fs.existsSync(file)) fs.rmSync(file);
  }
}
