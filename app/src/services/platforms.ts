// Подключение Площадок (тикет 30): вход в аккаунт (OAuth со state, только Админ), канал Telegram, канал TikTok в Buffer.
// Токены сервис пишет в .env сам (SecretStore), в базе — только чей аккаунт и до какого срока доступ.
// Продление токенов Instagram и Threads (~на 50-й день), предупреждение за 7 дней, «истёк» — Публикации ждут.
import crypto from "node:crypto";
import { accessState } from "../domain/publication.ts";
import { PLATFORM_NAMES } from "../domain/settings.ts";
import { PLATFORMS, type Platform } from "../domain/types.ts";
import { FakeAdapter, PlatformError, type PlatformAdapter } from "../platforms/adapter.ts";
import { BufferTikTokAdapter, tiktokChannels } from "../platforms/buffer.ts";
import { form, http } from "../platforms/http.ts";
import { FB, FacebookAdapter, GRAPH_VERSION, InstagramAdapter, META_SCOPES, TH, THREADS_SCOPES, ThreadsAdapter } from "../platforms/meta.ts";
import { TelegramChannelAdapter, checkChannel } from "../platforms/telegram.ts";
import { GOOGLE_SCOPES, YouTubeAdapter, googleAccessToken } from "../platforms/youtube.ts";
import { audit } from "./audit.ts";
import { iso, type Actor, type Ctx } from "./context.ts";
import { UserError, actorOf, notifyAdmins, type PersonRow } from "./people.ts";

export type Provider = "google" | "meta" | "threads";
export const PROVIDERS: Provider[] = ["google", "meta", "threads"];

/** Через какой вход подключается Площадка; Telegram и TikTok — без OAuth. */
export const PROVIDER_OF: Partial<Record<Platform, Provider>> = { youtube: "google", facebook: "meta", instagram: "meta", threads: "threads" };
const PROVIDER_KEYS: Record<Provider, [string, string, string]> = {
  google: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "Google · YouTube"],
  meta: ["META_APP_ID", "META_APP_SECRET", "Meta · Instagram, Facebook, Threads"],
  threads: ["THREADS_APP_ID", "THREADS_APP_SECRET", "Meta · Threads"],
};
/** Какие токены стереть при отключении Площадки. */
const TOKENS_OF: Partial<Record<Platform, string[]>> = {
  youtube: ["GOOGLE_REFRESH_TOKEN"],
  facebook: ["META_PAGE_TOKEN"],
  instagram: ["META_USER_TOKEN"],
  threads: ["THREADS_TOKEN"],
};

export type ConnectionRow = {
  platform: Platform;
  status: "connected" | "expired" | "disconnected";
  account: string;
  account_id: string;
  extra: string;
  expires_at: string | null;
  renewed_at: string | null;
  warned_for: string | null;
  connected_at: string | null;
  connected_by: string;
  problem: string | null;
  updated_at: string;
};

const SERVICE: Actor = { id: null, name: "Сервис" };
const hash = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const redirectUri = (ctx: Ctx, p: Provider) => `${ctx.config.publicUrl}/oauth/${p}/callback`;
const secretGetter = (ctx: Ctx) => (n: string) => ctx.secrets.get(n);

export function getConnection(ctx: Ctx, p: Platform): ConnectionRow | undefined {
  return ctx.db.prepare("SELECT * FROM platform_connections WHERE platform = ?").get(p) as ConnectionRow | undefined;
}

export function isConnected(ctx: Ctx, p: Platform): boolean {
  return getConnection(ctx, p)?.status === "connected";
}

function upsert(ctx: Ctx, p: Platform, c: Partial<ConnectionRow> & { status: ConnectionRow["status"] }) {
  const now = iso(ctx.now());
  const cur = getConnection(ctx, p);
  const row = { account: "", account_id: "", extra: "{}", expires_at: null, renewed_at: null, warned_for: null, connected_at: null, connected_by: "", problem: null, ...cur, ...c, updated_at: now };
  ctx.db.prepare(`INSERT INTO platform_connections (platform, status, account, account_id, extra, expires_at, renewed_at, warned_for, connected_at,
      connected_by, problem, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (platform) DO UPDATE SET status = excluded.status, account = excluded.account, account_id = excluded.account_id, extra = excluded.extra,
      expires_at = excluded.expires_at, renewed_at = excluded.renewed_at, warned_for = excluded.warned_for, connected_at = excluded.connected_at,
      connected_by = excluded.connected_by, problem = excluded.problem, updated_at = excluded.updated_at`)
    .run(p, row.status, row.account, row.account_id, row.extra, row.expires_at, row.renewed_at, row.warned_for, row.connected_at, row.connected_by, row.problem, now);
}

const extraOf = (c?: ConnectionRow): Record<string, string> => {
  try {
    return JSON.parse(c?.extra ?? "{}");
  } catch {
    return {};
  }
};

// ---------- адаптер Площадки

/** Адаптер по способу публикации и подключению. Заглушки — в автотестах (ctx.adapters) и при PLATFORMS_FAKE=1. */
const fakes = new Map<Platform, FakeAdapter>();
export function adapterFor(ctx: Ctx, p: Platform): PlatformAdapter {
  const given = ctx.adapters?.[p];
  if (given) return given;
  if (ctx.config.platformsFake) {
    if (!fakes.has(p)) fakes.set(p, new FakeAdapter(p));
    return fakes.get(p)!;
  }
  ctx.secrets.reload(); // токены могла записать служба «веб» после входа Админа
  const c = getConnection(ctx, p);
  const base = { fetch: ctx.fetch, secret: secretGetter(ctx) };
  const accountId = c?.status === "connected" ? c.account_id : "";
  switch (p) {
    case "youtube": return new YouTubeAdapter(base);
    case "facebook": return new FacebookAdapter({ ...base, accountId });
    case "instagram": return new InstagramAdapter({ ...base, accountId });
    case "threads": return new ThreadsAdapter({ ...base, accountId });
    case "telegram":
      return new TelegramChannelAdapter({ fetch: ctx.fetch, apiUrl: ctx.config.telegramApiUrl, token: () => ctx.secrets.get("TELEGRAM_BOT_TOKEN"), chatId: accountId, username: extraOf(c).username ?? "" });
    case "tiktok": return new BufferTikTokAdapter({ ...base, channelId: accountId });
  }
}

// ---------- список для Настроек

export function connectionsView(ctx: Ctx) {
  const now = ctx.now();
  return Object.fromEntries(PLATFORMS.map((p) => {
    const c = getConnection(ctx, p);
    const provider = PROVIDER_OF[p] ?? null;
    const keys = provider ? PROVIDER_KEYS[provider] : p === "tiktok" ? ["BUFFER_ACCESS_TOKEN", "BUFFER_ACCESS_TOKEN", "TikTok через Буфер"] : ["TELEGRAM_BOT_TOKEN", "TELEGRAM_BOT_TOKEN", "Telegram"];
    const keysOk = ctx.config.platformsFake || (ctx.secrets.has(keys[0]!) && ctx.secrets.has(keys[1]!));
    const exp = c?.expires_at ? new Date(c.expires_at) : null;
    const waiting = (ctx.db.prepare("SELECT COUNT(*) AS n FROM publications WHERE platform = ? AND status = 'waiting_connection'").get(p) as { n: number }).n;
    return [p, {
      status: c?.status ?? "disconnected",
      account: c?.account ?? "",
      expiresAt: c?.expires_at ?? null,
      expiring: c?.status === "connected" && !!exp && (accessState(exp, now) === "warn"),
      autoRenew: p === "threads" || p === "instagram",
      connectedAt: c?.connected_at ?? null,
      connectedBy: c?.connected_by ?? "",
      problem: c?.problem ?? null,
      kind: provider ? "oauth" : p === "telegram" ? "channel" : "buffer",
      keysOk,
      keysGroup: keys[2],
      waiting,
    }];
  }));
}

// ---------- после подключения: Журнал, Уведомление, ждавшие Публикации выходят сами

async function connected(ctx: Ctx, admin: PersonRow, platforms: Platform[], ip?: string): Promise<void> {
  const now = iso(ctx.now());
  let resumed = 0;
  for (const p of platforms) {
    resumed += Number(ctx.db.prepare(`UPDATE publications SET status = 'scheduled', next_attempt_at = ?, attempts = 0, error = NULL, started_at = NULL,
      updated_at = ? WHERE platform = ? AND status = 'waiting_connection'`).run(now, now, p).changes);
  }
  const list = platforms.map((p) => `${PLATFORM_NAMES[p]}${getConnection(ctx, p)?.account ? ` (${getConnection(ctx, p)!.account})` : ""}`).join(", ");
  audit(ctx, actorOf(admin, ip), "platform_connected", `Подключено: ${list}${resumed ? ` · ждавших Публикаций выйдет: ${resumed}` : ""}`);
  await notifyAdmins(ctx, "platform_connected", "Площадка подключена",
    `${list} — подключил(а) ${admin.display_name}.${resumed ? ` Ждавшие подключения Публикации (${resumed}) выйдут сейчас.` : ""}`, "🔌");
}

/** Доступ истёк или отозван: отметить, предупредить Админов один раз. */
export async function markExpired(ctx: Ctx, p: Platform, reason: string): Promise<void> {
  const c = getConnection(ctx, p);
  if (c?.status !== "connected") return;
  upsert(ctx, p, { status: "expired", problem: reason.slice(0, 300) });
  audit(ctx, SERVICE, "platform_expired", `${PLATFORM_NAMES[p]}: доступ истёк — ${reason}`);
  await notifyAdmins(ctx, "platform_expired", `Доступ к ${PLATFORM_NAMES[p]} истёк`,
    `${reason}\nПубликации ждут подключения и выйдут сами после переподключения: ${ctx.config.publicUrl}/settings/platforms`, "⚠️");
}

// ---------- вход OAuth

function requireKeys(ctx: Ctx, provider: Provider) {
  const [id, secret, group] = PROVIDER_KEYS[provider];
  if (!ctx.secrets.has(id) || !ctx.secrets.has(secret)) throw new UserError(`Сначала введите ключи «${group}» на экране «Ключи»`);
  return { id: ctx.secrets.get(id)!, secret: ctx.secrets.get(secret)! };
}

/** «Подключить»: ссылка входа в аккаунт Площадки со state (15 мин, одноразовый, только этот Админ). */
export async function startConnect(ctx: Ctx, admin: PersonRow, p: Platform, ip?: string): Promise<{ url: string } | { done: true }> {
  if (admin.role !== "admin") throw new UserError("Подключает только Админ", "forbidden", 403);
  if (ctx.config.platformsFake) {
    const now = iso(ctx.now());
    upsert(ctx, p, { status: "connected", account: `заглушка ${PLATFORM_NAMES[p]}`, account_id: `fake-${p}`, connected_at: now, connected_by: admin.display_name, problem: null,
      expires_at: p === "threads" || p === "instagram" ? iso(new Date(ctx.now().getTime() + 60 * 86_400_000)) : null, warned_for: null });
    await connected(ctx, admin, [p], ip);
    return { done: true };
  }
  const provider = PROVIDER_OF[p];
  if (!provider) throw new UserError("Эта Площадка подключается без входа");
  const keys = requireKeys(ctx, provider);
  const state = crypto.randomBytes(24).toString("base64url");
  const now = ctx.now();
  ctx.db.prepare("DELETE FROM oauth_states WHERE expires_at < ?").run(iso(now));
  ctx.db.prepare("INSERT INTO oauth_states (state_hash, provider, person_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .run(hash(state), provider, admin.id, iso(now), iso(new Date(now.getTime() + 15 * 60_000)));
  const redirect = redirectUri(ctx, provider);
  if (provider === "google") {
    const q = new URLSearchParams({
      client_id: keys.id, redirect_uri: redirect, response_type: "code", scope: GOOGLE_SCOPES.join(" "),
      access_type: "offline", prompt: "consent", include_granted_scopes: "true", state,
    });
    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${q}` };
  }
  if (provider === "meta") {
    const q = new URLSearchParams({ client_id: keys.id, redirect_uri: redirect, response_type: "code", scope: META_SCOPES.join(","), state });
    return { url: `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${q}` };
  }
  const q = new URLSearchParams({ client_id: keys.id, redirect_uri: redirect, response_type: "code", scope: THREADS_SCOPES.join(","), state });
  return { url: `https://threads.net/oauth/authorize?${q}` };
}

/** Адрес возврата: проверка state и того, что вернулся тот же Админ; обмен кода на токены. Ответ — куда вернуть панель. */
export async function finishConnect(ctx: Ctx, admin: PersonRow | null, provider: string, q: Record<string, string>, ip?: string): Promise<string> {
  const back = (msg: string, ok = false) => `/settings/platforms?${ok ? "connected" : "error"}=${encodeURIComponent(msg)}`;
  if (!PROVIDERS.includes(provider as Provider)) return back("Неизвестный вход");
  const st = q.state ? (ctx.db.prepare("SELECT * FROM oauth_states WHERE state_hash = ?").get(hash(q.state)) as { provider: string; person_id: number; expires_at: string; used_at: string | null } | undefined) : undefined;
  if (!st || st.provider !== provider || st.used_at || new Date(st.expires_at) < ctx.now()) return back("Ссылка входа устарела — нажмите «Подключить» ещё раз");
  ctx.db.prepare("UPDATE oauth_states SET used_at = ? WHERE state_hash = ?").run(iso(ctx.now()), hash(q.state!));
  if (!admin || admin.id !== st.person_id || admin.role !== "admin") return back("Вход начат другим человеком — войдите в панель тем же Админом");
  if (q.error || q.error_description) return back(`Площадка отказала во входе: ${q.error_description ?? q.error_message ?? q.error}`);
  if (!q.code) return back("Площадка не вернула код входа");
  const code = q.code.replace(/#_$/, "");
  try {
    const done = provider === "google" ? await finishGoogle(ctx, admin, code) : provider === "meta" ? await finishMeta(ctx, admin, code) : await finishThreads(ctx, admin, code);
    await connected(ctx, admin, done, ip);
    return back(done.map((p) => PLATFORM_NAMES[p]).join(", "), true);
  } catch (e) {
    const msg = e instanceof PlatformError || e instanceof UserError ? e.message : `сбой связи: ${(e as Error).message}`;
    audit(ctx, actorOf(admin, ip), "platform_connect_failed", `Подключение (${provider}) не удалось: ${msg}`);
    return back(msg);
  }
}

async function finishGoogle(ctx: Ctx, admin: PersonRow, code: string): Promise<Platform[]> {
  const keys = requireKeys(ctx, "google");
  const t = await http(ctx.fetch, "https://oauth2.googleapis.com/token", form({
    client_id: keys.id, client_secret: keys.secret, code, grant_type: "authorization_code", redirect_uri: redirectUri(ctx, "google"),
  }));
  if (t.status !== 200 || !t.body?.access_token) throw new PlatformError(`Google: ${t.body?.error_description ?? t.body?.error ?? `HTTP ${t.status}`}`);
  if (!t.body.refresh_token) throw new PlatformError("Google не выдал долгий доступ — уберите «Hartmann Content Factory» в myaccount.google.com → Безопасность → Сторонние приложения и подключите снова");
  const granted = String(t.body.scope ?? "");
  const missing = GOOGLE_SCOPES.filter((s) => !granted.includes(s)).map((s) => s.split("/").pop());
  if (missing.some((m) => m === "youtube.upload")) throw new PlatformError("Не выдано право загрузки видео (youtube.upload) — при входе отметьте все галочки");
  const ch = await http(ctx.fetch, "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { authorization: `Bearer ${t.body.access_token}` } });
  const channel = ch.body?.items?.[0];
  if (!channel) throw new PlatformError("У этого аккаунта Google нет канала YouTube");
  ctx.secrets.write("GOOGLE_REFRESH_TOKEN", t.body.refresh_token, ctx.now());
  upsert(ctx, "youtube", {
    status: "connected", account: channel.snippet?.title ?? channel.id, account_id: String(channel.id), connected_at: iso(ctx.now()), connected_by: admin.display_name,
    expires_at: null, warned_for: null, problem: missing.length ? `не выданы права: ${missing.join(", ")} — правка вышедших или аналитика не заработают` : null,
  });
  return ["youtube"];
}

async function metaToken(ctx: Ctx, params: Record<string, string>): Promise<{ token: string; expiresAt: string | null }> {
  const keys = requireKeys(ctx, "meta");
  const t = await http(ctx.fetch, `${FB}/oauth/access_token?${new URLSearchParams({ client_id: keys.id, client_secret: keys.secret, ...params })}`);
  if (t.status !== 200 || !t.body?.access_token) throw new PlatformError(`Meta: ${t.body?.error?.message ?? `HTTP ${t.status}`}`);
  const dbg = await http(ctx.fetch, `${FB}/debug_token?${new URLSearchParams({ input_token: t.body.access_token, access_token: `${keys.id}|${keys.secret}` })}`);
  const exp = Number(dbg.body?.data?.expires_at ?? 0);
  const fallback = t.body.expires_in ? new Date(ctx.now().getTime() + Number(t.body.expires_in) * 1000) : null;
  return { token: t.body.access_token, expiresAt: exp > 0 ? iso(new Date(exp * 1000)) : fallback ? iso(fallback) : null };
}

async function finishMeta(ctx: Ctx, admin: PersonRow, code: string): Promise<Platform[]> {
  const short = await metaToken(ctx, { redirect_uri: redirectUri(ctx, "meta"), code });
  // Токен пользователя на ~60 дней (обмен кода на сервере обычно сразу долгий; на всякий случай — fb_exchange_token).
  const long = await metaToken(ctx, { grant_type: "fb_exchange_token", fb_exchange_token: short.token }).catch(() => short);
  const acc = await http(ctx.fetch, `${FB}/me/accounts?${new URLSearchParams({ fields: "id,name,access_token,instagram_business_account{id,username}", access_token: long.token })}`);
  const pages = (acc.body?.data ?? []) as any[];
  if (!pages.length) throw new PlatformError("Вход прошёл, но Страниц не видно — при входе отметьте Страницу компании");
  const page = pages.find((x) => x.instagram_business_account) ?? pages[0];
  const now = iso(ctx.now());
  ctx.secrets.write("META_PAGE_TOKEN", String(page.access_token), ctx.now());
  ctx.secrets.write("META_USER_TOKEN", long.token, ctx.now());
  upsert(ctx, "facebook", { status: "connected", account: String(page.name), account_id: String(page.id), connected_at: now, connected_by: admin.display_name, expires_at: null, warned_for: null, problem: null });
  const ig = page.instagram_business_account;
  if (!ig) {
    upsert(ctx, "instagram", { status: "disconnected", problem: `У Страницы «${page.name}» не виден Instagram — при входе отметьте аккаунт Instagram` });
    return ["facebook"];
  }
  upsert(ctx, "instagram", {
    status: "connected", account: ig.username ? `@${ig.username}` : String(ig.id), account_id: String(ig.id), extra: JSON.stringify({ pageId: String(page.id) }),
    connected_at: now, connected_by: admin.display_name, expires_at: long.expiresAt, renewed_at: now, warned_for: null, problem: null,
  });
  return ["facebook", "instagram"];
}

async function finishThreads(ctx: Ctx, admin: PersonRow, code: string): Promise<Platform[]> {
  const keys = requireKeys(ctx, "threads");
  const t = await http(ctx.fetch, "https://graph.threads.net/oauth/access_token", form({
    client_id: keys.id, client_secret: keys.secret, grant_type: "authorization_code", redirect_uri: redirectUri(ctx, "threads"), code,
  }));
  if (t.status !== 200 || !t.body?.access_token) throw new PlatformError(`Threads: ${t.body?.error?.message ?? t.body?.error_message ?? `HTTP ${t.status}`}`);
  // Короткий токен (1 ч) → долгий (60 дней).
  const l = await http(ctx.fetch, `https://graph.threads.net/access_token?${new URLSearchParams({ grant_type: "th_exchange_token", client_secret: keys.secret, access_token: t.body.access_token })}`);
  if (l.status !== 200 || !l.body?.access_token) throw new PlatformError(`Threads: долгий токен не выдан — ${l.body?.error?.message ?? `HTTP ${l.status}`}`);
  // id — только из /me (строкой): user_id в ответе выше больше 2^53 (тикет 25).
  const me = await http(ctx.fetch, `${TH}/me?${new URLSearchParams({ fields: "id,username", access_token: l.body.access_token })}`);
  if (me.status !== 200 || !me.body?.id) throw new PlatformError(`Threads: аккаунт не прочитан — ${me.body?.error?.message ?? `HTTP ${me.status}`}`);
  const now = ctx.now();
  ctx.secrets.write("THREADS_TOKEN", l.body.access_token, now);
  upsert(ctx, "threads", {
    status: "connected", account: me.body.username ? `@${me.body.username}` : String(me.body.id), account_id: String(me.body.id), connected_at: iso(now),
    connected_by: admin.display_name, expires_at: iso(new Date(now.getTime() + Number(l.body.expires_in ?? 5_184_000) * 1000)), renewed_at: iso(now), warned_for: null, problem: null,
  });
  return ["threads"];
}

// ---------- Telegram-канал и TikTok в Buffer: без входа

export async function connectTelegram(ctx: Ctx, admin: PersonRow, channel: string, ip?: string): Promise<void> {
  if (ctx.config.platformsFake) return void (await startConnect(ctx, admin, "telegram", ip));
  const ch = channel.trim();
  if (!/^(@[A-Za-z0-9_]{4,}|-100\d{5,})$/.test(ch)) throw new UserError("Укажите канал как @имя или id вида -100…");
  if (!ctx.secrets.has("TELEGRAM_BOT_TOKEN")) throw new UserError("Сначала введите токен бота на экране «Ключи»");
  try {
    const r = await checkChannel({ fetch: ctx.fetch, apiUrl: ctx.config.telegramApiUrl, token: () => ctx.secrets.get("TELEGRAM_BOT_TOKEN") }, ch);
    upsert(ctx, "telegram", {
      status: "connected", account: r.username || r.title, account_id: r.chatId, extra: JSON.stringify({ username: r.username.replace(/^@/, ""), title: r.title }),
      connected_at: iso(ctx.now()), connected_by: admin.display_name, expires_at: null, warned_for: null, problem: null,
    });
  } catch (e) {
    throw new UserError(e instanceof PlatformError ? e.message : `Telegram: ${(e as Error).message}`);
  }
  await connected(ctx, admin, ["telegram"], ip);
}

/** TikTok через Buffer: найти канал TikTok в Buffer. Несколько — вернуть список для выбора. */
export async function connectBuffer(ctx: Ctx, admin: PersonRow, channelId: string, ip?: string): Promise<{ choose?: { id: string; name: string }[] }> {
  if (ctx.config.platformsFake) return void (await startConnect(ctx, admin, "tiktok", ip)), {};
  if (!ctx.secrets.has("BUFFER_ACCESS_TOKEN")) throw new UserError("Сначала введите токен Buffer на экране «Ключи»");
  let list: { id: string; name: string }[];
  try {
    list = await tiktokChannels({ fetch: ctx.fetch, secret: secretGetter(ctx) });
  } catch (e) {
    throw new UserError(e instanceof PlatformError ? e.message : `Buffer: ${(e as Error).message}`);
  }
  if (!list.length) throw new UserError("В Buffer нет канала TikTok — подключите TikTok в Buffer и нажмите ещё раз");
  const pick = channelId ? list.find((c) => c.id === channelId) : list.length === 1 ? list[0] : undefined;
  if (!pick) return { choose: list };
  upsert(ctx, "tiktok", { status: "connected", account: pick.name || "TikTok", account_id: pick.id, connected_at: iso(ctx.now()), connected_by: admin.display_name, expires_at: null, warned_for: null, problem: null });
  await connected(ctx, admin, ["tiktok"], ip);
  return {};
}

export function disconnect(ctx: Ctx, admin: PersonRow, p: Platform, ip?: string): void {
  if (admin.role !== "admin") throw new UserError("Отключает только Админ", "forbidden", 403);
  const c = getConnection(ctx, p);
  if (!c || c.status === "disconnected") return;
  for (const t of TOKENS_OF[p] ?? []) ctx.secrets.clear(t, ctx.now());
  upsert(ctx, p, { status: "disconnected", problem: null, expires_at: null, warned_for: null });
  audit(ctx, actorOf(admin, ip), "platform_disconnected", `${PLATFORM_NAMES[p]} отключена${c.account ? ` (${c.account})` : ""}. Новые Публикации будут ждать подключения`);
}

// ---------- продление и предупреждения (работник, раз в час)

/** Продлить доступ Threads и Instagram (~на 50-й день), предупредить за 7 дней, отметить истёкший. */
export async function renewAccess(ctx: Ctx): Promise<string[]> {
  const out: string[] = [];
  const now = ctx.now();
  for (const p of ["threads", "instagram"] as Platform[]) {
    const c = getConnection(ctx, p);
    if (c?.status !== "connected" || !c.expires_at) continue;
    let state = accessState(new Date(c.expires_at), now);
    if (state === "renew" || state === "warn") {
      try {
        const next = ctx.config.platformsFake ? { token: "", expiresAt: iso(new Date(now.getTime() + 60 * 86_400_000)) } : await refreshToken(ctx, p);
        if (next.expiresAt && new Date(next.expiresAt) > new Date(c.expires_at)) {
          if (next.token) ctx.secrets.write(p === "threads" ? "THREADS_TOKEN" : "META_USER_TOKEN", next.token, now);
          upsert(ctx, p, { status: "connected", expires_at: next.expiresAt, renewed_at: iso(now), problem: null });
          audit(ctx, SERVICE, "platform_renewed", `${PLATFORM_NAMES[p]}: доступ продлён до ${next.expiresAt.slice(0, 10)}`);
          out.push(`${p}: продлён`);
          continue;
        }
      } catch (e) {
        out.push(`${p}: продлить не вышло — ${(e as Error).message}`);
        if ((e as PlatformError).accessExpired) {
          await markExpired(ctx, p, (e as Error).message);
          continue;
        }
      }
      state = accessState(new Date(c.expires_at), now);
    }
    if (state === "warn" && c.warned_for !== c.expires_at) {
      ctx.db.prepare("UPDATE platform_connections SET warned_for = ? WHERE platform = ?").run(c.expires_at, p);
      const day = new Date(new Date(c.expires_at).getTime() + 5 * 3600_000).toISOString().slice(0, 10).split("-").reverse().join(".");
      await notifyAdmins(ctx, "platform_expiring", `Доступ к ${PLATFORM_NAMES[p]} истекает ${day}`,
        `Сервис не смог продлить его сам. Нажмите «Переподключить» в Настройках → Площадки: ${ctx.config.publicUrl}/settings/platforms`, "⏳");
      out.push(`${p}: предупреждение`);
    }
    if (state === "expired") {
      await markExpired(ctx, p, "срок доступа кончился");
      out.push(`${p}: истёк`);
    }
  }
  return out;
}

async function refreshToken(ctx: Ctx, p: Platform): Promise<{ token: string; expiresAt: string | null }> {
  if (p === "threads") {
    const token = ctx.secrets.get("THREADS_TOKEN");
    if (!token) throw new PlatformError("нет токена Threads", true);
    const r = await http(ctx.fetch, `https://graph.threads.net/refresh_access_token?${new URLSearchParams({ grant_type: "th_refresh_token", access_token: token })}`);
    if (r.status !== 200 || !r.body?.access_token) throw new PlatformError(`Threads: ${r.body?.error?.message ?? `HTTP ${r.status}`}`, r.body?.error?.code === 190);
    return { token: r.body.access_token, expiresAt: iso(new Date(ctx.now().getTime() + Number(r.body.expires_in ?? 5_184_000) * 1000)) };
  }
  const token = ctx.secrets.get("META_USER_TOKEN");
  if (!token) throw new PlatformError("нет токена Instagram", true);
  return metaToken(ctx, { grant_type: "fb_exchange_token", fb_exchange_token: token });
}

/** Для «Проверить» в будущем и автотестов: жив ли доступ Google (refresh → access). */
export async function googleAlive(ctx: Ctx): Promise<boolean> {
  try {
    await googleAccessToken({ fetch: ctx.fetch, secret: secretGetter(ctx) });
    return true;
  } catch {
    return false;
  }
}

