// Экран «Ключи»: сохранить/заменить (с копией .env), «Проверить» пробным запросом, запись в Журнал.
import { KEY_GROUPS, groupOfKey, keyValueProblem, type KeyGroup } from "../domain/keys.ts";
import { probeAnthropic } from "./ai.ts";
import { audit } from "./audit.ts";
import { iso, type Ctx } from "./context.ts";
import { UserError, actorOf, type PersonRow } from "./people.ts";

export type KeyView = {
  name: string;
  label: string;
  hint?: string;
  isSet: boolean;
  setAt: string | null;
  setBy: string | null;
};
export type GroupView = {
  id: string;
  title: string;
  note?: string;
  keys: KeyView[];
  check: { at: string; ok: boolean; message: string } | null;
};

type MetaRow = { name: string; set_at: string | null; set_by: string | null; check_at: string | null; check_ok: number | null; check_message: string | null };

export function listKeys(ctx: Ctx): GroupView[] {
  const rows = new Map(
    (ctx.db.prepare("SELECT * FROM secrets_meta").all() as MetaRow[]).map((r) => [r.name, r]),
  );
  return KEY_GROUPS.map((g) => {
    const first = rows.get(g.keys[0]!.name);
    return {
      id: g.id,
      title: g.title,
      note: g.note,
      keys: g.keys.map((k) => ({
        name: k.name,
        label: k.label,
        hint: k.hint,
        isSet: ctx.secrets.has(k.name),
        setAt: rows.get(k.name)?.set_at ?? null,
        setBy: rows.get(k.name)?.set_by ?? null,
      })),
      // Результат проверки хранится у первого ключа группы.
      check: first?.check_at ? { at: first.check_at, ok: first.check_ok === 1, message: first.check_message ?? "" } : null,
    };
  });
}

export async function saveKey(ctx: Ctx, admin: PersonRow, name: string, value: string, ip: string) {
  const v = value.trim();
  const problem = keyValueProblem(name, v);
  if (problem) throw new UserError(problem);
  const group = groupOfKey(name)!;
  const label = group.keys.find((k) => k.name === name)!.label;
  const replaced = ctx.secrets.has(name);
  const now = ctx.now();
  ctx.secrets.write(name, v, now);
  ctx.db
    .prepare(
      `INSERT INTO secrets_meta (name, set_at, set_by) VALUES (?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET set_at = excluded.set_at, set_by = excluded.set_by`,
    )
    .run(name, iso(now), admin.display_name);
  audit(ctx, actorOf(admin, ip), "key_saved", `Ключ ${replaced ? "заменён" : "сохранён"}: ${group.title} — ${label} (${name})`);

  if (name === "TELEGRAM_BOT_TOKEN") ctx.onBotTokenChanged?.();
  if ((name === "TELEGRAM_API_ID" || name === "TELEGRAM_API_HASH") && ctx.config.botRestartCmd
      && ctx.secrets.has("TELEGRAM_API_ID") && ctx.secrets.has("TELEGRAM_API_HASH")) {
    const r = await ctx.runCommand(ctx.config.botRestartCmd);
    audit(ctx, { id: null, name: "Сервис" }, "bot_api_restart",
      r.ok ? "Локальный Bot API перезапущен с новыми api_id/api_hash" : `Не удалось перезапустить Bot API: ${r.output.slice(0, 200)}`);
  }
  // После каждого сохранения проверка запускается сама.
  return checkGroup(ctx, admin, group.id, ip);
}

export async function checkGroup(ctx: Ctx, admin: PersonRow, groupId: string, ip: string) {
  const group = KEY_GROUPS.find((g) => g.id === groupId);
  if (!group) throw new UserError("Такой группы ключей нет", "not_found", 404);
  let result: { ok: boolean; message: string };
  try {
    result = await probe(ctx, group);
  } catch (e) {
    result = { ok: false, message: `ошибка: ${(e as Error).message}` };
  }
  const now = iso(ctx.now());
  ctx.db
    .prepare(
      `INSERT INTO secrets_meta (name, check_at, check_ok, check_message) VALUES (?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET check_at = excluded.check_at, check_ok = excluded.check_ok,
       check_message = excluded.check_message`,
    )
    .run(group.keys[0]!.name, now, result.ok ? 1 : 0, result.message);
  audit(ctx, actorOf(admin, ip), "key_checked", `Проверка ключей «${group.title}»: ${result.message}`);
  return { at: now, ...result };
}

// ---------- пробные запросы (во время тестов fetch — заглушка, наружу ничего не уходит)

async function probe(ctx: Ctx, group: KeyGroup): Promise<{ ok: boolean; message: string }> {
  const missing = group.keys.filter((k) => !ctx.secrets.has(k.name)).map((k) => k.label);
  const s = (n: string) => ctx.secrets.get(n)!;
  const timeout = () => AbortSignal.timeout(15_000);
  const http = async (url: string, init: RequestInit = {}) => {
    const res = await ctx.fetch(url, { ...init, signal: timeout() });
    let body: any = null;
    try {
      body = await res.json();
    } catch {
      /* не JSON */
    }
    return { status: res.status, body };
  };
  const errText = (b: any, status: number) =>
    String(b?.error?.message ?? b?.error_description ?? b?.error ?? b?.description ?? `HTTP ${status}`).slice(0, 160);

  switch (group.id) {
    case "ai": {
      if (missing.length) return { ok: false, message: "не задан" };
      const r = await http("https://api.openai.com/v1/models", { headers: { authorization: `Bearer ${s("OPENAI_API_KEY")}` } });
      return r.status === 200 ? { ok: true, message: "работает" } : { ok: false, message: `ошибка: ${errText(r.body, r.status)}` };
    }
    case "anthropic":
      return probeAnthropic(ctx);
    case "meta": {
      if (missing.length) return { ok: false, message: `не задан: ${missing.join(", ")}` };
      const q = new URLSearchParams({ client_id: s("META_APP_ID"), client_secret: s("META_APP_SECRET"), grant_type: "client_credentials" });
      const r = await http(`https://graph.facebook.com/oauth/access_token?${q}`);
      return r.status === 200 && r.body?.access_token ? { ok: true, message: "работает" } : { ok: false, message: `ошибка: ${errText(r.body, r.status)}` };
    }
    case "threads": {
      if (missing.length) return { ok: false, message: `не задан: ${missing.join(", ")}` };
      const q = new URLSearchParams({ client_id: s("THREADS_APP_ID"), client_secret: s("THREADS_APP_SECRET"), grant_type: "client_credentials" });
      const r = await http(`https://graph.threads.net/oauth/access_token?${q}`);
      return r.status === 200 && r.body?.access_token ? { ok: true, message: "работает" } : { ok: false, message: `ошибка: ${errText(r.body, r.status)}` };
    }
    case "google": {
      if (missing.length) return { ok: false, message: `не задан: ${missing.join(", ")}` };
      // Обмен заведомо неверного кода: «invalid_grant» значит, что Client ID и Secret приняты.
      const r = await http("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: s("GOOGLE_CLIENT_ID"),
          client_secret: s("GOOGLE_CLIENT_SECRET"),
          code: "probe",
          grant_type: "authorization_code",
          redirect_uri: `${ctx.config.publicUrl}/oauth/google/callback`,
        }).toString(),
      });
      if (r.body?.error === "invalid_grant") return { ok: true, message: "работает" };
      return { ok: false, message: `ошибка: ${errText(r.body, r.status)}` };
    }
    case "buffer": {
      if (missing.length) return { ok: false, message: "не задан" };
      const r = await http("https://api.buffer.com", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${s("BUFFER_ACCESS_TOKEN")}` },
        body: JSON.stringify({ query: "query { account { id } }" }),
      });
      return r.status === 200 && !r.body?.errors ? { ok: true, message: "работает" }
        : { ok: false, message: `ошибка: ${errText(r.body?.errors?.[0] ?? r.body, r.status)}` };
    }
    case "telegram": {
      if (!ctx.secrets.has("TELEGRAM_BOT_TOKEN")) return { ok: false, message: "не задан: Токен бота" };
      const me = await ctx.telegram.getMe(s("TELEGRAM_BOT_TOKEN"));
      if (!me.ok) return { ok: false, message: `ошибка: ${me.error}` };
      const tail = missing.length ? ` · не заданы ${missing.join(", ")} (нужны для файлов больше 20 МБ)` : "";
      return { ok: true, message: `работает · бот @${me.username}${tail}` };
    }
    case "apify": {
      if (missing.length) return { ok: false, message: "не задан" };
      const r = await http("https://api.apify.com/v2/users/me", { headers: { authorization: `Bearer ${s("APIFY_TOKEN")}` } });
      return r.status === 200 ? { ok: true, message: "работает" } : { ok: false, message: `ошибка: ${errText(r.body, r.status)}` };
    }
  }
  return { ok: false, message: "ошибка: неизвестная группа" };
}
