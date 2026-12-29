// YouTube напрямую (тикеты 02, 14): загрузка videos.insert (resumable), правка videos.update.
// Доступ: refresh token из входа Google (GOOGLE_REFRESH_TOKEN), обмен на access token перед каждым вызовом.
import fs from "node:fs";
import { Readable } from "node:stream";
import { PlatformError, failure, type PlatformAdapter, type PublishInput, type PublishResult, type UpdateResult } from "./adapter.ts";
import { form, http, type Fetch } from "./http.ts";

export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/youtube.force-ssl", // правка вышедших (тикет 14)
  "https://www.googleapis.com/auth/yt-analytics.readonly", // аналитика (этап 2)
];

export type Deps = { fetch: Fetch; secret: (name: string) => string | undefined };

const API = "https://www.googleapis.com/youtube/v3";

export async function googleAccessToken(d: Deps): Promise<string> {
  const refresh = d.secret("GOOGLE_REFRESH_TOKEN");
  if (!refresh) throw new PlatformError("YouTube не подключён", true);
  const r = await http(d.fetch, "https://oauth2.googleapis.com/token", form({
    client_id: d.secret("GOOGLE_CLIENT_ID") ?? "",
    client_secret: d.secret("GOOGLE_CLIENT_SECRET") ?? "",
    refresh_token: refresh,
    grant_type: "refresh_token",
  }), 30_000);
  if (r.status === 200 && r.body?.access_token) return r.body.access_token;
  // invalid_grant: доступ отозван, пароль сменён или приложение в режиме Testing (7 дней).
  const expired = r.body?.error === "invalid_grant" || r.body?.error === "unauthorized_client";
  throw new PlatformError(`Google: ${r.body?.error_description ?? r.body?.error ?? `HTTP ${r.status}`}`, expired);
}

export function ytError(r: { status: number; body: any }, what: string): PlatformError {
  const e = r.body?.error ?? {};
  const reason = e.errors?.[0]?.reason ?? "";
  const expired = r.status === 401;
  const quota = reason === "quotaExceeded" || reason === "uploadLimitExceeded" ? " (дневная квота YouTube)" : "";
  return new PlatformError(`${what}: ${e.message ?? `HTTP ${r.status}`}${quota}`.slice(0, 260), expired);
}

/** Shorts — вертикальное или квадратное видео до 3 минут; иначе обычное видео канала. */
export const isShort = (i: Pick<PublishInput, "width" | "height" | "durationSec">) =>
  (i.width ?? 0) <= (i.height ?? 0) && (i.durationSec ?? 0) <= 180;

export class YouTubeAdapter implements PlatformAdapter {
  readonly platform = "youtube" as const;
  private d: Deps;
  constructor(d: Deps) {
    this.d = d;
  }

  async publish(i: PublishInput): Promise<PublishResult> {
    try {
      const token = await googleAccessToken(this.d);
      const meta = {
        snippet: { title: (i.title || i.text.split("\n")[0] || "Видео").slice(0, 100), description: i.text.slice(0, 5000), tags: i.hashtags.map((h) => h.replace(/^#/, "")).slice(0, 15) },
        status: { privacyStatus: "public", selfDeclaredMadeForKids: false },
      };
      const start = await this.d.fetch(`https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json; charset=UTF-8",
          "x-upload-content-length": String(i.size),
          "x-upload-content-type": "video/*",
        },
        body: JSON.stringify(meta),
        signal: AbortSignal.timeout(60_000),
      });
      const location = start.headers.get("location");
      if (!start.ok || !location) {
        const body = await start.json().catch(() => ({}));
        throw ytError({ status: start.status, body }, "YouTube: загрузка не началась");
      }
      const up = await http(this.d.fetch, location, {
        method: "PUT",
        headers: { "content-type": "video/*", "content-length": String(i.size) },
        body: Readable.toWeb(fs.createReadStream(i.videoPath)) as any,
        // @ts-expect-error — Node fetch: тело-поток требует duplex
        duplex: "half",
      }, 60 * 60_000);
      if (up.status !== 200 && up.status !== 201) throw ytError(up, "YouTube: файл не принят");
      const id = String(up.body?.id ?? "");
      if (!id) throw new PlatformError("YouTube: нет id видео в ответе");
      return { ok: true, externalId: id, url: isShort(i) ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}` };
    } catch (e) {
      return failure(e);
    }
  }

  /** Правка: прочитать snippet целиком и отправить его же с новым заголовком и описанием, иначе теги сотрутся. */
  async updateText(id: string, t: { title: string; text: string; hashtags: string[] }): Promise<UpdateResult> {
    try {
      const token = await googleAccessToken(this.d);
      const auth = { authorization: `Bearer ${token}` };
      const cur = await http(this.d.fetch, `${API}/videos?part=snippet&id=${encodeURIComponent(id)}`, { headers: auth });
      if (cur.status !== 200) throw ytError(cur, "YouTube: видео не прочитать");
      const snippet = cur.body?.items?.[0]?.snippet;
      if (!snippet) throw new PlatformError("YouTube: видео не найдено — возможно, удалено на канале");
      const next = { ...snippet, title: (t.title || snippet.title).slice(0, 100), description: t.text.slice(0, 5000), tags: t.hashtags.map((h) => h.replace(/^#/, "")).slice(0, 15) };
      delete next.thumbnails;
      delete next.localized;
      const r = await http(this.d.fetch, `${API}/videos?part=snippet`, {
        method: "PUT",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ id, snippet: next }),
      });
      if (r.status !== 200) throw ytError(r, "YouTube: текст не обновлён");
      return { ok: true };
    } catch (e) {
      return failure(e);
    }
  }

  /** Удалить видео с канала (scope youtube.force-ssl). 204 — удалено, 404 — его уже нет. */
  async remove(id: string): Promise<UpdateResult> {
    try {
      const token = await googleAccessToken(this.d);
      const r = await http(this.d.fetch, `${API}/videos?id=${encodeURIComponent(id)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
      if (r.status !== 204 && r.status !== 200 && r.status !== 404) throw ytError(r, "YouTube: видео не удалено");
      return { ok: true };
    } catch (e) {
      return failure(e);
    }
  }
}
