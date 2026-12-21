// Настройки (тикет 26): чтение с значениями по умолчанию, сохранение с проверкой и записью в Журнал действий.
import fs from "node:fs";
import { eventsFor, parsePrefs, prefsFor, type NotifyPrefs } from "../domain/notify.ts";
import {
  SECTION_IDS,
  SettingsError,
  changeText,
  diffSection,
  mergeDefaults,
  normalizeSection,
  type SectionId,
  type Settings,
} from "../domain/settings.ts";
import { audit } from "./audit.ts";
import { iso, type Ctx } from "./context.ts";
import { UserError, activePeople, actorOf, type PersonRow } from "./people.ts";

export function getSection<K extends SectionId>(ctx: Ctx, id: K): Settings[K] {
  const row = ctx.db.prepare("SELECT value FROM settings WHERE key = ?").get(id) as { value: string } | undefined;
  let stored: unknown = null;
  try {
    stored = row ? JSON.parse(row.value) : null;
  } catch {
    stored = null;
  }
  return mergeDefaults(id, stored);
}

export function getSettings(ctx: Ctx): Settings {
  const out = {} as Settings;
  for (const id of SECTION_IDS) (out as any)[id] = getSection(ctx, id);
  return out;
}

const adminNames = (ctx: Ctx) => Object.fromEntries(activePeople(ctx).filter((p) => p.role === "admin").map((p) => [p.id, p.display_name]));

/**
 * Сохранить присланные разделы. Каждый раздел проверяется целиком; если хоть один с ошибкой — не сохраняется ничего.
 * Каждое изменённое значение — отдельная строка в Журнале действий. Возвращает новые настройки и число изменений.
 */
export function saveSettings(ctx: Ctx, admin: PersonRow, input: unknown, ip: string): { settings: Settings; changes: number } {
  if (!input || typeof input !== "object") throw new UserError("Нечего сохранять");
  const names = adminNames(ctx);
  const adminIds = Object.keys(names).map(Number);
  const updates: [SectionId, unknown][] = [];
  const lines: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    if (!SECTION_IDS.includes(key as SectionId)) throw new UserError(`Неизвестный раздел настроек «${key}»`);
    const id = key as SectionId;
    let next;
    try {
      next = normalizeSection(id, value, { adminIds });
    } catch (e) {
      if (e instanceof SettingsError) throw new UserError(e.message);
      throw e;
    }
    const changes = diffSection(id, getSection(ctx, id), next, { people: names });
    if (changes.length === 0) continue;
    updates.push([id, next]);
    lines.push(...changes.map(changeText));
  }
  const now = iso(ctx.now());
  ctx.db.exec("BEGIN");
  try {
    for (const [id, value] of updates) {
      ctx.db
        .prepare(
          `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        )
        .run(id, JSON.stringify(value), now, admin.display_name);
    }
    for (const l of lines) audit(ctx, actorOf(admin, ip), "settings", `Настройки · ${l}`);
    ctx.db.exec("COMMIT");
  } catch (e) {
    ctx.db.exec("ROLLBACK");
    throw e;
  }
  return { settings: getSettings(ctx), changes: lines.length };
}

/** Для вкладки «Хранение и копии»: свободное место на диске с данными. */
export function diskInfo(ctx: Ctx): { freeGb: number; totalGb: number } | null {
  try {
    const s = fs.statfsSync(ctx.config.dataDir);
    const gb = (n: number) => Math.round((n * s.bsize * 10) / 1024 ** 3) / 10;
    return { freeGb: gb(s.bavail), totalGb: gb(s.blocks) };
  } catch {
    return null;
  }
}

// ---------- «Мои уведомления»

export function notifyPrefsView(p: PersonRow) {
  const prefs = prefsFor(p.role, parsePrefs(p.notify_telegram));
  return {
    telegramLinked: p.telegram_id !== null,
    events: eventsFor(p.role).map((e) => ({ id: e.id, label: e.label, hint: e.hint ?? "", telegram: prefs[e.id]! })),
  };
}

export function saveNotifyPrefs(ctx: Ctx, p: PersonRow, input: unknown, ip: string) {
  if (!input || typeof input !== "object") throw new UserError("Нечего сохранять");
  const before = prefsFor(p.role, parsePrefs(p.notify_telegram));
  const next: NotifyPrefs = { ...before };
  for (const [k, v] of Object.entries(input)) {
    if (!(k in before)) throw new UserError(`Неизвестное событие «${k}»`);
    if (typeof v !== "boolean") throw new UserError("Ожидалось да/нет");
    next[k] = v;
  }
  const events = eventsFor(p.role);
  const changed = events.filter((e) => before[e.id] !== next[e.id]);
  if (changed.length === 0) return notifyPrefsView(p);
  const json = JSON.stringify(next);
  ctx.db.prepare("UPDATE people SET notify_telegram = ? WHERE id = ?").run(json, p.id);
  for (const e of changed) {
    audit(ctx, actorOf(p, ip), "notify_prefs", `Мои уведомления · ${e.label}: Telegram ${next[e.id] ? "вкл" : "выкл"}`);
  }
  return notifyPrefsView({ ...p, notify_telegram: json });
}
