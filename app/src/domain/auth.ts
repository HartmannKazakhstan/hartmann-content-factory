// Правила входа в панель (тикет 15). Чистые функции — их проверяют автотесты.
import crypto from "node:crypto";
import { promisify } from "node:util";

const MIN = 60_000;
export const AUTH = {
  passwordMinLength: 10,
  maxFailures: 5,
  lockMs: 15 * MIN,
  codeTtlMs: 5 * MIN,
  codeMaxAttempts: 5,
  sessionMs: 30 * 24 * 60 * MIN,
  /** Срок входа продлевается не чаще раза в минуту, чтобы не писать в базу на каждый запрос. */
  sessionTouchMs: MIN,
  resetTtlMs: 15 * MIN,
  inviteTtlMs: 7 * 24 * 60 * MIN,
  createLoginTtlMs: 24 * 60 * MIN,
  bindTelegramTtlMs: 30 * MIN,
  auditKeepDays: 365,
} as const;

export type LinkKind = "invite" | "create_login" | "reset" | "bind_telegram";
export const LINK_TTL: Record<LinkKind, number> = {
  invite: AUTH.inviteTtlMs,
  create_login: AUTH.createLoginTtlMs,
  reset: AUTH.resetTtlMs,
  bind_telegram: AUTH.bindTelegramTtlMs,
};

/** Логин хранится в нижнем регистре: латиница, цифры, точка, дефис, подчёркивание, 3–32 знака. */
export function normalizeLogin(raw: string): string {
  return raw.trim().toLowerCase();
}

export function loginProblem(login: string): string | null {
  if (!/^[a-z0-9._-]{3,32}$/.test(login)) return "Логин: 3–32 знака, латинские буквы, цифры, точка, дефис или _";
  return null;
}

export function passwordProblem(password: string): string | null {
  if (password.length < AUTH.passwordMinLength) return `Пароль — не короче ${AUTH.passwordMinLength} символов`;
  if (password.length > 200) return "Пароль слишком длинный";
  return null;
}

// Пароль хранится только необратимым хешем. scrypt встроен в Node (без нативных модулей),
// стойкость того же класса, что bcrypt/argon2: подбор дорогой по памяти и времени.
const scrypt = promisify(crypto.scrypt) as (
  pw: string,
  salt: Buffer,
  len: number,
  opts: crypto.ScryptOptions,
) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) {
    // Тратим то же время, что и на проверку, чтобы по скорости ответа не было видно, есть ли такой логин.
    await scrypt(password, crypto.randomBytes(16), 32, SCRYPT);
    return false;
  }
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const got = await scrypt(password, Buffer.from(salt, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return crypto.timingSafeEqual(expected, got);
}

export function newToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function newLoginCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashCode(code: string, challengeToken: string): string {
  return crypto.createHash("sha256").update(`${challengeToken}:${code}`).digest("hex");
}

// ---- Подбор пароля: 5 неверных подряд — логин закрыт на 15 минут.

export type FailureState = { count: number; lockedUntil: Date | null };

export function isLocked(state: FailureState | null, now: Date): boolean {
  return !!state?.lockedUntil && state.lockedUntil.getTime() > now.getTime();
}

/** Следующее состояние после неверного пароля. `lockedNow` — логин только что закрыт (нужно Уведомление). */
export function afterFailure(state: FailureState | null, now: Date): FailureState & { lockedNow: boolean } {
  // После снятия блока счёт начинается заново.
  const prev = state && !(state.lockedUntil && state.lockedUntil <= now) ? state.count : 0;
  const count = prev + 1;
  if (count >= AUTH.maxFailures) {
    return { count: 0, lockedUntil: new Date(now.getTime() + AUTH.lockMs), lockedNow: true };
  }
  return { count, lockedUntil: null, lockedNow: false };
}

export function attemptsLeft(state: FailureState): number {
  return AUTH.maxFailures - state.count;
}

/** Вход действует 30 дней с последнего захода. */
export function sessionExpiry(lastSeen: Date): Date {
  return new Date(lastSeen.getTime() + AUTH.sessionMs);
}

/** Код из Telegram спрашивается только у Админа и только при новом входе. */
export function needsTelegramCode(role: "admin" | "operator"): boolean {
  return role === "admin";
}

export function auditCutoff(now: Date): Date {
  return new Date(now.getTime() - AUTH.auditKeepDays * 24 * 60 * MIN);
}

/** Браузер и система из User-Agent — для списка «Мои входы». */
export function describeDevice(ua: string): string {
  const browser =
    /Edg\//.test(ua) ? "Edge" :
    /OPR\/|Opera/.test(ua) ? "Opera" :
    /YaBrowser/.test(ua) ? "Яндекс Браузер" :
    /Firefox\//.test(ua) ? "Firefox" :
    /Chrome\//.test(ua) ? "Chrome" :
    /Safari\//.test(ua) ? "Safari" : "Браузер";
  const os =
    /iPhone|iPad/.test(ua) ? "iPhone/iPad" :
    /Android/.test(ua) ? "Android" :
    /Windows/.test(ua) ? "Windows" :
    /Mac OS X/.test(ua) ? "macOS" :
    /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} · ${os}` : browser;
}
