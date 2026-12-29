// Люди, вход в панель, одноразовые ссылки (тикет 15, 23).
import {
  AUTH,
  LINK_TTL,
  afterFailure,
  describeDevice,
  attemptsLeft,
  hashCode,
  hashPassword,
  hashToken,
  isLocked,
  loginProblem,
  needsTelegramCode,
  newLoginCode,
  newToken,
  normalizeLogin,
  passwordProblem,
  sessionExpiry,
  verifyPassword,
  type FailureState,
  type LinkKind,
} from "../domain/auth.ts";
import type { NoteRef } from "../domain/notify.ts";
import type { PublishMode, Role } from "../domain/types.ts";
import { audit } from "./audit.ts";
import { iso, type Actor, type Ctx } from "./context.ts";
import { deliver } from "./notifications.ts";

export type PersonRow = {
  id: number;
  role: Role;
  display_name: string;
  telegram_id: number | null;
  publish_mode: PublishMode;
  login: string | null;
  password_hash: string | null;
  last_login_at: string | null;
  deleted_at: string | null;
  created_at: string;
  /** «Мои уведомления»: JSON {событие: да/нет} или NULL — по умолчанию (тикет 26). */
  notify_telegram: string | null;
};

export type Meta = { ip: string; userAgent: string };

export class UserError extends Error {
  code: string;
  status: number;
  constructor(message: string, code = "bad_request", status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const actorOf = (p: PersonRow, ip?: string): Actor => ({ id: p.id, name: p.display_name, ip });

// ---------- люди

export function getPerson(ctx: Ctx, id: number): PersonRow | undefined {
  return ctx.db.prepare("SELECT * FROM people WHERE id = ? AND deleted_at IS NULL").get(id) as PersonRow | undefined;
}

export function activePeople(ctx: Ctx): PersonRow[] {
  return ctx.db
    .prepare("SELECT * FROM people WHERE deleted_at IS NULL ORDER BY role, id")
    .all() as PersonRow[];
}

function admins(ctx: Ctx): PersonRow[] {
  return activePeople(ctx).filter((p) => p.role === "admin");
}

function byLogin(ctx: Ctx, login: string): PersonRow | undefined {
  return ctx.db.prepare("SELECT * FROM people WHERE login = ? AND deleted_at IS NULL").get(login) as
    | PersonRow
    | undefined;
}

export function byTelegram(ctx: Ctx, telegramId: number): PersonRow | undefined {
  return ctx.db.prepare("SELECT * FROM people WHERE telegram_id = ? AND deleted_at IS NULL").get(telegramId) as
    | PersonRow
    | undefined;
}

/** Установка завершена, когда есть Админ с привязанным Telegram (иначе ему некуда слать код). */
export function setupDone(ctx: Ctx): boolean {
  return admins(ctx).some((a) => a.telegram_id !== null && a.login !== null);
}

/** Уведомление Админам: в панели всегда, в Telegram — если Админ отметил это событие в «Моих уведомлениях». */
export async function notifyAdmins(ctx: Ctx, kind: string, title: string, body: string, icon = "⚠️", ref: NoteRef = {}): Promise<void> {
  await deliver(ctx, admins(ctx), { kind, title, body, icon, ...ref });
}

// ---------- одноразовые ссылки

export function createLink(
  ctx: Ctx,
  kind: LinkKind,
  opts: { personId?: number | null; role?: Role | null; createdBy?: number | null },
): string {
  const token = newToken();
  const now = ctx.now();
  ctx.db
    .prepare(
      `INSERT INTO link_tokens (token_hash, kind, person_id, role, created_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      hashToken(token),
      kind,
      opts.personId ?? null,
      opts.role ?? null,
      opts.createdBy ?? null,
      iso(now),
      iso(new Date(now.getTime() + LINK_TTL[kind])),
    );
  return token;
}

type LinkRow = {
  id: number;
  kind: LinkKind;
  person_id: number | null;
  role: Role | null;
  created_by: number | null;
  expires_at: string;
  used_at: string | null;
};

export function peekLink(ctx: Ctx, token: string, kinds: LinkKind[]): LinkRow | null {
  const row = ctx.db.prepare("SELECT * FROM link_tokens WHERE token_hash = ?").get(hashToken(token)) as
    | LinkRow
    | undefined;
  if (!row || !kinds.includes(row.kind) || row.used_at || row.expires_at <= iso(ctx.now())) return null;
  if (row.person_id !== null && !getPerson(ctx, row.person_id)) return null;
  return row;
}

function useLink(ctx: Ctx, id: number) {
  ctx.db.prepare("UPDATE link_tokens SET used_at = ? WHERE id = ?").run(iso(ctx.now()), id);
}

/** Прежние ссылки того же вида для человека больше не действуют. */
function revokeLinks(ctx: Ctx, personId: number, kinds: LinkKind[]) {
  ctx.db
    .prepare(
      `UPDATE link_tokens SET used_at = ? WHERE person_id = ? AND used_at IS NULL
       AND kind IN (${kinds.map(() => "?").join(",")})`,
    )
    .run(iso(ctx.now()), personId, ...kinds);
}

export function botLink(username: string, payload: string): string {
  return `https://t.me/${username}?start=${payload}`;
}

export function panelLink(ctx: Ctx, path: string, token: string): string {
  return `${ctx.config.publicUrl}${path}?t=${encodeURIComponent(token)}`;
}

// ---------- установка: первый Админ

export async function setupFirstAdmin(
  ctx: Ctx,
  input: { displayName: string; login: string; password: string },
  ip: string,
): Promise<{ bindLink: string }> {
  if (setupDone(ctx)) throw new UserError("Установка уже завершена", "setup_done", 409);
  const login = normalizeLogin(input.login);
  const problem = loginProblem(login) ?? passwordProblem(input.password);
  if (problem) throw new UserError(problem);
  const name = input.displayName.trim() || login;
  const me = await ctx.telegram.getMe();
  if (!me.ok) throw new UserError("Бот не отвечает: сначала нужен рабочий токен бота", "bot_missing");

  // Незавершённая прошлая попытка установки — убираем.
  for (const a of admins(ctx)) {
    if (a.telegram_id === null) {
      ctx.db.prepare("UPDATE link_tokens SET used_at = ? WHERE person_id = ?").run(iso(ctx.now()), a.id);
      ctx.db.prepare("UPDATE people SET deleted_at = ?, login = NULL WHERE id = ?").run(iso(ctx.now()), a.id);
    }
  }
  const hash = await hashPassword(input.password);
  const r = ctx.db
    .prepare(
      `INSERT INTO people (role, display_name, login, password_hash, password_changed_at, publish_mode)
       VALUES ('admin', ?, ?, ?, ?, 'immediate')`,
    )
    .run(name, login, hash, iso(ctx.now()));
  const id = Number(r.lastInsertRowid);
  audit(ctx, { id, name, ip }, "setup", `Установка: создан первый Админ «${name}» (логин ${login})`);
  const token = createLink(ctx, "bind_telegram", { personId: id });
  return { bindLink: botLink(me.username, `bind_${token}`) };
}

// ---------- вход

function failureState(ctx: Ctx, login: string): FailureState | null {
  const row = ctx.db.prepare("SELECT count, locked_until FROM login_failures WHERE login = ?").get(login) as
    | { count: number; locked_until: string | null }
    | undefined;
  return row ? { count: row.count, lockedUntil: row.locked_until ? new Date(row.locked_until) : null } : null;
}

export type LoginResult =
  | { kind: "session"; token: string; person: PersonRow }
  | { kind: "code"; challenge: string }
  | { kind: "bad"; attemptsLeft: number }
  | { kind: "locked"; until: string };

export async function passwordLogin(ctx: Ctx, rawLogin: string, password: string, meta: Meta): Promise<LoginResult> {
  const login = normalizeLogin(rawLogin).slice(0, 64);
  const now = ctx.now();
  let state = failureState(ctx, login);
  if (isLocked(state, now)) return { kind: "locked", until: iso(state!.lockedUntil!) };

  const checked = byLogin(ctx, login);
  const matches = await verifyPassword(password, checked?.password_hash ?? null);
  // Пока пароль проверялся, его могли сбросить, а человека удалить: решаем по тому, что в базе сейчас (тикет 51).
  state = failureState(ctx, login);
  if (isLocked(state, now)) return { kind: "locked", until: iso(state!.lockedUntil!) };
  const person = byLogin(ctx, login);
  const ok = matches && person?.id === checked?.id && person?.password_hash === checked?.password_hash;
  if (!ok || !person) {
    const next = afterFailure(state, now);
    ctx.db
      .prepare(
        `INSERT INTO login_failures (login, count, last_at, locked_until) VALUES (?, ?, ?, ?)
         ON CONFLICT (login) DO UPDATE SET count = excluded.count, last_at = excluded.last_at,
         locked_until = excluded.locked_until`,
      )
      .run(login, next.count, iso(now), next.lockedUntil ? iso(next.lockedUntil) : null);
    if (next.lockedNow) {
      const who = person ? `${person.display_name} (логин ${login})` : `несуществующий логин «${login}»`;
      audit(ctx, { id: null, name: "Сервис", ip: meta.ip }, "login_locked",
        `Вход закрыт на 15 мин: ${AUTH.maxFailures} неверных паролей подряд — ${who}, IP ${meta.ip}`);
      if (person) {
        await notifyAdmins(ctx, "login_locked", "Вход в панель закрыт на 15 минут",
          `${AUTH.maxFailures} неверных паролей подряд: ${who}, IP ${meta.ip}.`);
      }
      return { kind: "locked", until: iso(next.lockedUntil!) };
    }
    return { kind: "bad", attemptsLeft: attemptsLeft(next) };
  }

  ctx.db.prepare("DELETE FROM login_failures WHERE login = ?").run(login);
  if (needsTelegramCode(person.role)) {
    if (!person.telegram_id) throw new UserError("К этому входу не привязан Telegram — обратитесь к другому Админу");
    const challenge = newToken();
    const code = newLoginCode();
    ctx.db
      .prepare(
        `INSERT INTO login_challenges (token_hash, person_id, code_hash, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(hashToken(challenge), person.id, hashCode(code, challenge), iso(now), iso(new Date(now.getTime() + AUTH.codeTtlMs)));
    const sent = await ctx.telegram.sendMessage(
      person.telegram_id,
      `Код входа в панель: ${code}\nДействует 5 минут. Если входите не вы — смените пароль.`,
    );
    if (!sent) throw new UserError("Бот не смог отправить код. Проверьте токен бота.", "bot_failed", 502);
    return { kind: "code", challenge };
  }
  return { kind: "session", token: createSession(ctx, person, meta), person };
}

export type CodeResult =
  | { kind: "session"; token: string; person: PersonRow }
  | { kind: "bad"; attemptsLeft: number }
  | { kind: "expired" };

export function verifyLoginCode(ctx: Ctx, challenge: string, code: string, meta: Meta): CodeResult {
  const row = ctx.db.prepare("SELECT * FROM login_challenges WHERE token_hash = ?").get(hashToken(challenge)) as
    | { id: number; person_id: number; code_hash: string; attempts: number; expires_at: string; used_at: string | null }
    | undefined;
  const now = ctx.now();
  if (!row || row.used_at || row.expires_at <= iso(now) || row.attempts >= AUTH.codeMaxAttempts) return { kind: "expired" };
  const person = getPerson(ctx, row.person_id);
  if (!person) return { kind: "expired" };
  if (hashCode(code.replace(/\D/g, ""), challenge) !== row.code_hash) {
    ctx.db.prepare("UPDATE login_challenges SET attempts = attempts + 1 WHERE id = ?").run(row.id);
    const left = AUTH.codeMaxAttempts - row.attempts - 1;
    return left > 0 ? { kind: "bad", attemptsLeft: left } : { kind: "expired" };
  }
  ctx.db.prepare("UPDATE login_challenges SET used_at = ? WHERE id = ?").run(iso(now), row.id);
  return { kind: "session", token: createSession(ctx, person, meta), person };
}

// ---------- входы (сессии)

export type SessionRow = {
  id: number;
  person_id: number;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  user_agent: string;
  ip: string;
};

export function createSession(ctx: Ctx, person: PersonRow, meta: Meta): string {
  const token = newToken();
  const now = ctx.now();
  // Вход с нового устройства (тикет 32): браузер и система, которых у человека ещё не было. Первый вход — не новость.
  const seen = (ctx.db.prepare("SELECT DISTINCT user_agent FROM sessions WHERE person_id = ?").all(person.id) as { user_agent: string }[])
    .map((r) => describeDevice(r.user_agent));
  const device = describeDevice(meta.userAgent);
  if (seen.length > 0 && !seen.includes(device)) {
    void notifyAdmins(ctx, "login_new_device", "Вход с нового устройства", `${person.display_name} · ${device} · IP ${meta.ip}`, "🔐")
      .catch((e) => console.error("Уведомление о новом устройстве:", (e as Error).message));
  }
  ctx.db
    .prepare(
      `INSERT INTO sessions (person_id, token_hash, created_at, last_seen_at, expires_at, user_agent, ip)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(person.id, hashToken(token), iso(now), iso(now), iso(sessionExpiry(now)), meta.userAgent.slice(0, 300), meta.ip);
  ctx.db.prepare("UPDATE people SET last_login_at = ? WHERE id = ?").run(iso(now), person.id);
  audit(ctx, actorOf(person, meta.ip), "login", `Вход в панель (${meta.ip})`);
  return token;
}

/** Человек по cookie входа; продлевает срок (30 дней с последнего захода). */
export function resolveSession(ctx: Ctx, token: string, meta?: Meta): { person: PersonRow; sessionId: number } | null {
  const row = ctx.db
    .prepare("SELECT * FROM sessions WHERE token_hash = ? AND ended_at IS NULL")
    .get(hashToken(token)) as SessionRow | undefined;
  const now = ctx.now();
  if (!row || row.expires_at <= iso(now)) return null;
  const person = getPerson(ctx, row.person_id);
  if (!person) return null;
  if (now.getTime() - new Date(row.last_seen_at).getTime() >= AUTH.sessionTouchMs) {
    ctx.db
      .prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ?, ip = COALESCE(?, ip) WHERE id = ?")
      .run(iso(now), iso(sessionExpiry(now)), meta?.ip ?? null, row.id);
  }
  return { person, sessionId: row.id };
}

export function listSessions(ctx: Ctx, personId: number): SessionRow[] {
  return ctx.db
    .prepare(
      `SELECT id, person_id, created_at, last_seen_at, expires_at, user_agent, ip FROM sessions
       WHERE person_id = ? AND ended_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC`,
    )
    .all(personId, iso(ctx.now())) as SessionRow[];
}

export function endSession(ctx: Ctx, sessionId: number): void {
  ctx.db.prepare("UPDATE sessions SET ended_at = ? WHERE id = ? AND ended_at IS NULL").run(iso(ctx.now()), sessionId);
}

/** Завершает все входы человека, и начатые тоже: выданный код больше не пустит (тикет 51). Возвращает, сколько было входов. */
export function endAllSessions(ctx: Ctx, personId: number): number {
  ctx.db.prepare("UPDATE login_challenges SET used_at = ? WHERE person_id = ? AND used_at IS NULL").run(iso(ctx.now()), personId);
  const r = ctx.db
    .prepare("UPDATE sessions SET ended_at = ? WHERE person_id = ? AND ended_at IS NULL")
    .run(iso(ctx.now()), personId);
  return Number(r.changes);
}

// ---------- бот: Приглашение, привязка Telegram, сброс

function fullName(u: { first_name?: string; last_name?: string; username?: string }): string {
  return [u.first_name, u.last_name].filter(Boolean).join(" ").trim() || u.username || "Без имени";
}

/** Человек открыл ссылку бота `?start=…` или написал команду. Возвращает ответ бота. */
export async function handleBotStart(
  ctx: Ctx,
  from: { id: number; first_name?: string; last_name?: string; username?: string },
  payload: string,
): Promise<{ text: string; button?: { text: string; url: string } }> {
  const known = byTelegram(ctx, from.id);

  if (payload.startsWith("inv_")) {
    const link = peekLink(ctx, payload.slice(4), ["invite"]);
    if (!link) return { text: "Приглашение не действует: оно уже использовано или устарело. Попросите Админа создать новое." };
    if (known) return { text: `Вы уже в панели как ${known.display_name}. Приглашение не понадобилось.` };
    useLink(ctx, link.id);
    const name = fullName(from);
    const role = link.role ?? "operator";
    const r = ctx.db
      .prepare("INSERT INTO people (role, display_name, telegram_id) VALUES (?, ?, ?)")
      .run(role, name, from.id);
    const personId = Number(r.lastInsertRowid);
    const inviter = link.created_by ? getPerson(ctx, link.created_by) : undefined;
    audit(ctx, { id: personId, name }, "invite_accepted",
      `Приглашение принято: ${name} — ${role === "admin" ? "Админ" : "Оператор"}` +
        (inviter ? ` (пригласил ${inviter.display_name})` : ""));
    const token = createLink(ctx, "create_login", { personId });
    const url = panelLink(ctx, "/welcome", token);
    return {
      text: `Здравствуйте, ${name}! Вы добавлены в Контент-завод Hartmann как ${role === "admin" ? "Админ" : "Оператор"}.\n` +
        `Создайте вход в панель (ссылка действует 24 часа):\n${url}`,
      button: { text: "Создать вход в панель", url },
    };
  }

  if (payload.startsWith("bind_")) {
    const link = peekLink(ctx, payload.slice(5), ["bind_telegram"]);
    if (!link || !link.person_id) return { text: "Ссылка привязки не действует. Начните установку заново." };
    if (known && known.id !== link.person_id) return { text: "Этот Telegram уже привязан к другому человеку в панели." };
    useLink(ctx, link.id);
    ctx.db.prepare("UPDATE people SET telegram_id = ? WHERE id = ?").run(from.id, link.person_id);
    const p = getPerson(ctx, link.person_id)!;
    audit(ctx, actorOf(p), "telegram_bound", `Telegram привязан к ${p.display_name}`);
    return { text: `Готово: Telegram привязан. Сюда будут приходить коды входа в панель.\nВойти: ${ctx.config.publicUrl}/login` };
  }

  if (payload === "reset" || payload === "/reset") {
    if (!known) return { text: "Вас нет в панели. Чтобы попасть в неё, нужно Приглашение от Админа." };
    return sendResetLink(ctx, known, null);
  }

  if (known) {
    return { text: `Здравствуйте, ${known.display_name}! Панель: ${ctx.config.publicUrl}\nЗабыли пароль — отправьте /reset.` };
  }
  return { text: "Это служебный бот Контент-завода Hartmann. Чтобы попасть в панель, нужно Приглашение от Админа." };
}

/** Ссылка на сброс пароля (15 мин) или, если входа ещё нет, «Создать вход в панель». */
function sendResetLink(ctx: Ctx, person: PersonRow, by: PersonRow | null) {
  if (!person.login) {
    revokeLinks(ctx, person.id, ["create_login"]);
    const url = panelLink(ctx, "/welcome", createLink(ctx, "create_login", { personId: person.id }));
    return { text: `Создайте вход в панель (ссылка действует 24 часа):\n${url}`, button: { text: "Создать вход в панель", url } };
  }
  revokeLinks(ctx, person.id, ["reset"]);
  const url = panelLink(ctx, "/reset", createLink(ctx, "reset", { personId: person.id }));
  audit(ctx, by ? actorOf(by) : actorOf(person), "reset_link",
    by ? `Ссылка на сброс пароля отправлена ${person.display_name}` : `Запрошен сброс пароля (${person.display_name})`);
  return {
    text: `Сброс пароля для входа «${person.login}». Ссылка действует 15 минут:\n${url}\nЕсли это не вы — просто не открывайте её.`,
    button: { text: "Задать новый пароль", url },
  };
}

/** «Забыли пароль?» на странице входа: бот присылает ссылку. Ответ одинаковый, есть логин или нет. */
export async function requestReset(ctx: Ctx, rawLogin: string): Promise<void> {
  const person = byLogin(ctx, normalizeLogin(rawLogin));
  if (!person?.telegram_id) return;
  const msg = sendResetLink(ctx, person, null);
  await ctx.telegram.sendMessage(person.telegram_id, msg.text, { button: msg.button });
}

export function linkInfo(ctx: Ctx, token: string): { kind: LinkKind; name: string; login: string | null } | null {
  const link = peekLink(ctx, token, ["reset", "create_login"]);
  if (!link?.person_id) return null;
  const p = getPerson(ctx, link.person_id)!;
  return { kind: link.kind, name: p.display_name, login: p.login };
}

/** Действующая ссылка на человека. Зовём и после подсчёта хеша: за это время её могли использовать или отозвать. */
function personLink(ctx: Ctx, token: string, kind: LinkKind): LinkRow & { person_id: number } {
  const link = peekLink(ctx, token, [kind]);
  if (!link?.person_id) throw new UserError("Ссылка не действует: она устарела или уже использована", "link_invalid", 410);
  return { ...link, person_id: link.person_id };
}

/** Новый пароль по ссылке сброса: все прежние входы завершаются, начатые — тоже. */
export async function resetPassword(ctx: Ctx, token: string, password: string, ip: string): Promise<PersonRow> {
  personLink(ctx, token, "reset");
  const problem = passwordProblem(password);
  if (problem) throw new UserError(problem);
  const hash = await hashPassword(password);
  const link = personLink(ctx, token, "reset");
  useLink(ctx, link.id);
  ctx.db
    .prepare("UPDATE people SET password_hash = ?, password_changed_at = ? WHERE id = ?")
    .run(hash, iso(ctx.now()), link.person_id);
  const p = getPerson(ctx, link.person_id)!;
  ctx.db.prepare("DELETE FROM login_failures WHERE login = ?").run(p.login);
  const ended = endAllSessions(ctx, p.id);
  audit(ctx, actorOf(p, ip), "password_reset", `Пароль изменён по ссылке из Telegram, завершено входов: ${ended}`);
  return p;
}

/** «Создать вход в панель» по ссылке из Приглашения: логин и пароль, сразу вход. */
export async function createLogin(
  ctx: Ctx,
  token: string,
  rawLogin: string,
  password: string,
  meta: Meta,
): Promise<{ token: string; person: PersonRow }> {
  personLink(ctx, token, "create_login");
  const login = normalizeLogin(rawLogin);
  const problem = loginProblem(login) ?? passwordProblem(password);
  if (problem) throw new UserError(problem);
  const free = () => {
    if (byLogin(ctx, login)) throw new UserError("Такой логин уже занят");
  };
  free();
  const hash = await hashPassword(password);
  const link = personLink(ctx, token, "create_login");
  free();
  useLink(ctx, link.id);
  ctx.db
    .prepare("UPDATE people SET login = ?, password_hash = ?, password_changed_at = ? WHERE id = ?")
    .run(login, hash, iso(ctx.now()), link.person_id);
  const p = getPerson(ctx, link.person_id)!;
  audit(ctx, actorOf(p, meta.ip), "login_created", `Создан вход в панель: логин ${login}`);
  return { token: createSession(ctx, p, meta), person: p };
}

// ---------- действия Админа над людьми

export async function createInvitation(ctx: Ctx, admin: PersonRow, role: Role, ip: string): Promise<{ link: string; expiresAt: string }> {
  const me = await ctx.telegram.getMe();
  if (!me.ok) throw new UserError("Бот не отвечает — проверьте токен бота на экране «Ключи»", "bot_missing");
  const token = createLink(ctx, "invite", { role, createdBy: admin.id });
  audit(ctx, actorOf(admin, ip), "invite_created", `Создано Приглашение: ${role === "admin" ? "Админ" : "Оператор"}`);
  return { link: botLink(me.username, `inv_${token}`), expiresAt: iso(new Date(ctx.now().getTime() + LINK_TTL.invite)) };
}

export function listInvitations(ctx: Ctx) {
  return ctx.db
    .prepare(
      `SELECT l.id, l.role, l.created_at AS createdAt, l.expires_at AS expiresAt, p.display_name AS createdBy
       FROM link_tokens l LEFT JOIN people p ON p.id = l.created_by
       WHERE l.kind = 'invite' AND l.used_at IS NULL AND l.expires_at > ? ORDER BY l.id DESC`,
    )
    .all(iso(ctx.now())) as { id: number; role: Role; createdAt: string; expiresAt: string; createdBy: string | null }[];
}

export function cancelInvitation(ctx: Ctx, admin: PersonRow, id: number, ip: string) {
  const r = ctx.db
    .prepare("UPDATE link_tokens SET used_at = ? WHERE id = ? AND kind = 'invite' AND used_at IS NULL")
    .run(iso(ctx.now()), id);
  if (r.changes) audit(ctx, actorOf(admin, ip), "invite_cancelled", "Приглашение отменено");
}

function target(ctx: Ctx, id: number): PersonRow {
  const p = getPerson(ctx, id);
  if (!p) throw new UserError("Такого человека нет", "not_found", 404);
  return p;
}

/** Принудительный сброс: старый пароль больше не работает, входы завершены, бот присылает ссылку. */
export async function forceReset(ctx: Ctx, admin: PersonRow, id: number, ip: string): Promise<{ sent: boolean }> {
  const p = target(ctx, id);
  ctx.db.prepare("UPDATE people SET password_hash = NULL, password_changed_at = ? WHERE id = ?").run(iso(ctx.now()), p.id);
  const ended = endAllSessions(ctx, p.id);
  audit(ctx, actorOf(admin, ip), "password_force_reset",
    `Пароль сброшен принудительно: ${p.display_name}, завершено входов: ${ended}`);
  if (!p.telegram_id) return { sent: false };
  const msg = sendResetLink(ctx, p, admin);
  const sent = await ctx.telegram.sendMessage(
    p.telegram_id,
    `Админ ${admin.display_name} сбросил ваш пароль от панели.\n${msg.text}`,
    { button: msg.button },
  );
  return { sent };
}

export function deletePerson(ctx: Ctx, admin: PersonRow, id: number, ip: string): void {
  const p = target(ctx, id);
  if (p.id === admin.id) throw new UserError("Себя удалить нельзя");
  if (p.role === "admin" && admins(ctx).length <= 1) throw new UserError("Нельзя удалить последнего Админа");
  const now = iso(ctx.now());
  ctx.db.prepare("UPDATE people SET deleted_at = ?, login = NULL, telegram_id = NULL, password_hash = NULL WHERE id = ?").run(now, p.id);
  ctx.db.prepare("UPDATE link_tokens SET used_at = ? WHERE person_id = ? AND used_at IS NULL").run(now, p.id);
  const ended = endAllSessions(ctx, p.id);
  audit(ctx, actorOf(admin, ip), "person_deleted",
    `Удалён ${p.role === "admin" ? "Админ" : "Оператор"} ${p.display_name}, завершено входов: ${ended}`);
}

export function endPersonSessions(ctx: Ctx, admin: PersonRow, id: number, ip: string): number {
  const p = target(ctx, id);
  const ended = endAllSessions(ctx, p.id);
  audit(ctx, actorOf(admin, ip), "sessions_ended", `Завершены все входы: ${p.display_name} (${ended})`);
  return ended;
}

export function setPublishMode(ctx: Ctx, admin: PersonRow, id: number, mode: PublishMode, ip: string): void {
  const p = target(ctx, id);
  if (p.publish_mode === mode) return;
  ctx.db.prepare("UPDATE people SET publish_mode = ? WHERE id = ?").run(mode, p.id);
  audit(ctx, actorOf(admin, ip), "publish_mode",
    `Режим публикации ${p.display_name}: ${mode === "immediate" ? "«сразу»" : "«после Одобрения»"}`);
}
