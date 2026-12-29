// Facebook, Instagram, Threads напрямую (тикеты 01, 14, 25) — тот же путь, что проверен пробой тикета 25.
// Facebook: Reels (3–90 с) — байты файла на rupload.facebook.com; длиннее — /videos по ссылке. Токен Страницы.
// Instagram: контейнер REELS по ссылке → ждём FINISHED → media_publish. Токен пользователя Facebook.
// Threads: контейнер VIDEO по ссылке → ждём FINISHED → threads_publish. Токен Threads.
import fs from "node:fs";
import { PlatformError, failure, type PlatformAdapter, type PublishInput, type PublishResult, type UpdateResult } from "./adapter.ts";
import { form, http, metaError, sleep as realSleep, type Fetch } from "./http.ts";

export const GRAPH_VERSION = "v23.0";
export const FB = `https://graph.facebook.com/${GRAPH_VERSION}`;
export const TH = "https://graph.threads.net/v1.0";

/** Права входа Facebook (тикет 25) + аналитика (тикеты 35–36), чтобы потом не входить заново. */
export const META_SCOPES = [
  "pages_show_list", "pages_read_engagement", "pages_manage_posts", "instagram_basic", "instagram_content_publish",
  "business_management", "instagram_manage_insights", "read_insights",
];
export const THREADS_SCOPES = ["threads_basic", "threads_content_publish", "threads_manage_insights", "threads_delete"];

export type Deps = {
  fetch: Fetch;
  secret: (name: string) => string | undefined;
  /** id Страницы (Facebook), Instagram или пользователя Threads — строкой. */
  accountId: string;
  sleep?: (ms: number) => Promise<void>;
  /** Сколько ждать обработки видео Площадкой (по умолчанию 15 мин). */
  waitMs?: number;
};

const need = (d: Deps, name: string, what: string) => {
  const v = d.secret(name);
  if (!v || !d.accountId) throw new PlatformError(`${what} не подключён`, true);
  return v;
};

/** Ждать, пока Площадка обработает видео. check → true — готово. */
async function waitFor(d: Deps, what: string, check: () => Promise<boolean>): Promise<void> {
  const sleep = d.sleep ?? realSleep;
  const until = Date.now() + (d.waitMs ?? 15 * 60_000);
  for (;;) {
    if (await check()) return;
    if (Date.now() > until) throw new PlatformError(`${what}: Площадка не обработала видео за 15 минут`);
    await sleep(10_000);
  }
}

// ---------- Facebook

export class FacebookAdapter implements PlatformAdapter {
  readonly platform = "facebook" as const;
  private d: Deps;
  constructor(d: Deps) {
    this.d = d;
  }

  async publish(i: PublishInput): Promise<PublishResult> {
    try {
      const token = need(this.d, "META_PAGE_TOKEN", "Facebook");
      const page = this.d.accountId;
      const reel = !i.durationSec || (i.durationSec >= 3 && i.durationSec <= 90);
      let videoId: string;
      if (reel) {
        const start = await http(this.d.fetch, `${FB}/${page}/video_reels`, form({ upload_phase: "start", access_token: token }));
        if (start.status !== 200 || !start.body?.video_id) throw metaError(start, "Facebook: загрузка не началась");
        videoId = String(start.body.video_id);
        const up = await http(this.d.fetch, `https://rupload.facebook.com/video-upload/${GRAPH_VERSION}/${videoId}`, {
          method: "POST",
          headers: { authorization: `OAuth ${token}`, offset: "0", file_size: String(i.size) },
          // Файл целиком как Blob: fetch шлёт Content-Length (поток уходит chunked — rupload отвечает 400).
          body: await fs.openAsBlob(i.videoPath),
        }, 60 * 60_000);
        if (up.status !== 200 || up.body?.success === false) throw metaError(up, "Facebook: файл не принят");
        const fin = await http(this.d.fetch, `${FB}/${page}/video_reels`, form({
          upload_phase: "finish", video_id: videoId, video_state: "PUBLISHED", description: i.text, access_token: token,
        }));
        if (fin.status !== 200 || fin.body?.success === false) throw metaError(fin, "Facebook: публикация не принята");
      } else {
        // Длиннее 90 с — обычное видео Страницы: Facebook забирает файл по ссылке.
        const r = await http(this.d.fetch, `https://graph-video.facebook.com/${GRAPH_VERSION}/${page}/videos`, form({
          file_url: i.videoUrl, description: i.text, access_token: token,
        }), 5 * 60_000);
        if (r.status !== 200 || !r.body?.id) throw metaError(r, "Facebook: видео не принято");
        videoId = String(r.body.id);
      }
      let url: string | null = null;
      await waitFor(this.d, "Facebook", async () => {
        const s = await http(this.d.fetch, `${FB}/${videoId}?${new URLSearchParams({ fields: "status,permalink_url", access_token: token })}`);
        if (s.status !== 200) throw metaError(s, "Facebook: статус видео");
        const st = s.body?.status ?? {};
        if (st.video_status === "error") throw new PlatformError(`Facebook не принял видео: ${st.processing_phase?.error?.message ?? st.uploading_phase?.error?.message ?? "Video processing failed"}`);
        if (s.body?.permalink_url) url = String(s.body.permalink_url).startsWith("http") ? s.body.permalink_url : `https://www.facebook.com${s.body.permalink_url}`;
        return st.video_status === "ready" || st.publishing_phase?.status === "complete";
      });
      return { ok: true, externalId: videoId, url: url ?? `https://www.facebook.com/${videoId}` };
    } catch (e) {
      return failure(e);
    }
  }

  /** Удалить видео / Reels Страницы. */
  async remove(id: string): Promise<UpdateResult> {
    try {
      const token = need(this.d, "META_PAGE_TOKEN", "Facebook");
      const r = await http(this.d.fetch, `${FB}/${id}?${new URLSearchParams({ access_token: token })}`, { method: "DELETE" });
      if (r.status !== 200 || r.body?.success === false) throw metaError(r, "Facebook: видео не удалено");
      return { ok: true };
    } catch (e) {
      return failure(e);
    }
  }

  /** Описание видео / Reels (⚠️ тикет 14: проверить на первой правке). */
  async updateText(id: string, t: { text: string }): Promise<UpdateResult> {
    try {
      const token = need(this.d, "META_PAGE_TOKEN", "Facebook");
      const r = await http(this.d.fetch, `${FB}/${id}`, form({ description: t.text, access_token: token }));
      if (r.status !== 200 || r.body?.success === false) throw metaError(r, "Facebook: текст не обновлён");
      return { ok: true };
    } catch (e) {
      return failure(e);
    }
  }
}

// ---------- Instagram

export class InstagramAdapter implements PlatformAdapter {
  readonly platform = "instagram" as const;
  private d: Deps;
  constructor(d: Deps) {
    this.d = d;
  }

  async publish(i: PublishInput): Promise<PublishResult> {
    try {
      const token = need(this.d, "META_USER_TOKEN", "Instagram");
      const ig = this.d.accountId;
      const c = await http(this.d.fetch, `${FB}/${ig}/media`, form({
        media_type: "REELS", video_url: i.videoUrl, caption: i.text, share_to_feed: "true", access_token: token,
      }));
      if (c.status !== 200 || !c.body?.id) throw metaError(c, "Instagram: видео не принято");
      const container = String(c.body.id);
      await waitFor(this.d, "Instagram", async () => {
        const s = await http(this.d.fetch, `${FB}/${container}?${new URLSearchParams({ fields: "status_code,status", access_token: token })}`);
        if (s.status !== 200) throw metaError(s, "Instagram: статус видео");
        if (s.body?.status_code === "ERROR" || s.body?.status_code === "EXPIRED") throw new PlatformError(`Instagram не принял видео: ${s.body?.status ?? s.body.status_code}`);
        return s.body?.status_code === "FINISHED";
      });
      const p = await http(this.d.fetch, `${FB}/${ig}/media_publish`, form({ creation_id: container, access_token: token }));
      if (p.status !== 200 || !p.body?.id) throw metaError(p, "Instagram: публикация не принята");
      const id = String(p.body.id);
      const m = await http(this.d.fetch, `${FB}/${id}?${new URLSearchParams({ fields: "permalink", access_token: token })}`);
      return { ok: true, externalId: id, url: m.body?.permalink ?? null };
    } catch (e) {
      return failure(e);
    }
  }
}

// ---------- Threads

export class ThreadsAdapter implements PlatformAdapter {
  readonly platform = "threads" as const;
  private d: Deps;
  constructor(d: Deps) {
    this.d = d;
  }

  async publish(i: PublishInput): Promise<PublishResult> {
    try {
      const token = need(this.d, "THREADS_TOKEN", "Threads");
      const user = this.d.accountId;
      const c = await http(this.d.fetch, `${TH}/${user}/threads`, form({ media_type: "VIDEO", video_url: i.videoUrl, text: i.text, access_token: token }));
      if (c.status !== 200 || !c.body?.id) throw metaError(c, "Threads: видео не принято");
      const container = String(c.body.id);
      await waitFor(this.d, "Threads", async () => {
        const s = await http(this.d.fetch, `${TH}/${container}?${new URLSearchParams({ fields: "status,error_message", access_token: token })}`);
        if (s.status !== 200) throw metaError(s, "Threads: статус видео");
        if (s.body?.status === "ERROR" || s.body?.status === "EXPIRED") throw new PlatformError(`Threads не принял видео: ${s.body?.error_message ?? s.body.status}`);
        return s.body?.status === "FINISHED";
      });
      const p = await http(this.d.fetch, `${TH}/${user}/threads_publish`, form({ creation_id: container, access_token: token }));
      if (p.status !== 200 || !p.body?.id) throw metaError(p, "Threads: публикация не принята");
      const id = String(p.body.id);
      const m = await http(this.d.fetch, `${TH}/${id}?${new URLSearchParams({ fields: "permalink", access_token: token })}`);
      return { ok: true, externalId: id, url: m.body?.permalink ?? null };
    } catch (e) {
      return failure(e);
    }
  }

  /** Удалить пост (разрешение threads_delete — после переподключения Threads). */
  async remove(id: string): Promise<UpdateResult> {
    try {
      const token = need(this.d, "THREADS_TOKEN", "Threads");
      const r = await http(this.d.fetch, `${TH}/${id}?${new URLSearchParams({ access_token: token })}`, { method: "DELETE" });
      if (r.status !== 200 || r.body?.success === false) {
        const e = metaError(r, "Threads: пост не удалён");
        if (r.body?.error?.code === 10 || /permission/i.test(e.message)) {
          throw new PlatformError("Threads: нет разрешения на удаление — переподключите Threads в Настройках и повторите");
        }
        throw e;
      }
      return { ok: true };
    } catch (e) {
      return failure(e);
    }
  }
}
