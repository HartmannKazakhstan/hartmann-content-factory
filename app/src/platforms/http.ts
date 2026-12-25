// Общие HTTP-помощники адаптеров Площадок.
import { PlatformError } from "./adapter.ts";

export type Fetch = typeof fetch;

/**
 * JSON без потери точности: целые из 16+ цифр становятся строками.
 * У Meta ID больше 2^53 (тикет 25: user_id Threads …719 превращался в …720 и публикация падала).
 * Хвост длинной дроби — не ID: Apify отдаёт суммы вроде 0.00012345678901234567 (тикет 40).
 */
export function parseJsonSafe(text: string): any {
  const quoted = text.replace(/("(?:[^"\\]|\\.)*")|(?<![\d.])(-?\d{16,})(?=\s*[,}\]])/g, (m, str, big) => (str ? str : `"${big}"`));
  return JSON.parse(quoted);
}

export type HttpResult = { status: number; body: any; headers: Headers };

export async function http(fetchFn: Fetch, url: string, init: RequestInit = {}, timeoutMs = 60_000): Promise<HttpResult> {
  const res = await fetchFn(url, { ...init, signal: init.signal ?? AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let body: any = null;
  if (text) {
    try {
      body = parseJsonSafe(text);
    } catch {
      body = { raw: text.slice(0, 300) };
    }
  }
  return { status: res.status, body, headers: res.headers };
}

export const form = (params: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(params).toString(),
});

/** Ошибка Graph API Meta / Threads: код 190 и подкоды 458–467 — доступ истёк или отозван. */
export function metaError(r: HttpResult, what: string): PlatformError {
  const e = r.body?.error ?? {};
  const expired = e.code === 190 || e.type === "OAuthException" && [458, 459, 460, 463, 464, 467].includes(e.error_subcode) || r.status === 401;
  // rupload.facebook.com отвечает {debug_info: {message}} вместо {error}.
  const msg = e.error_user_msg || e.message || r.body?.debug_info?.message || r.body?.raw || `HTTP ${r.status}`;
  return new PlatformError(`${what}: ${String(msg).slice(0, 240)}`, expired);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
