// Текст чужого ролика (тикет 40): TikTok — готовые субтитры, Instagram — звук по ссылке → расшифровка.
// Чужие видео не храним: файл живёт во временной папке минуту и удаляется при любом исходе.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { FoundVideo } from "../domain/digest.ts";
import { TRANSCRIBE_MAX_BYTES, transcribe, type AiImage } from "./ai.ts";
import type { Ctx } from "./context.ts";
import { getSection } from "./settings.ts";

export type VideoText = { text: string | null; from: "subtitles" | "audio" | null; note: string | null };

const TMP = "cf-ideas-";
/** Ролик до 3 минут столько не весит; больше — что-то не то. */
const MAX_MEDIA_BYTES = 150 * 1024 * 1024;
const MAX_VTT_BYTES = 1024 * 1024;
/** Какие субтитры брать, если их несколько. */
const LANGS = [/^(rus|ru)/i, /^(kaz|kk)/i, /^(eng|en)/i];

/** WebVTT → сплошной текст: без меток времени, разметки и повторов соседних строк. */
export function vttText(vtt: string): string {
  const out: string[] = [];
  for (const block of vtt.replace(/\r/g, "").replace(/^\uFEFF/, "").split(/\n{2,}/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    for (const l of lines.slice(at + 1)) {
      const s = l.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
      if (s && s !== out[out.length - 1]) out.push(s);
    }
  }
  return out.join(" ");
}

/** Ссылки приходят из ответа сборщика: ходим только по https на обычные имена, не на адреса внутри сервера. */
export function safeUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const h = u.hostname.toLowerCase();
  const inner = !h.includes(".") || /^[\d.]+$/.test(h) || h.startsWith("[") || /\.(local|localhost|internal|lan|home|arpa)$/.test(h);
  return u.protocol === "https:" && !u.port && !u.username && !inner ? u : null;
}

/** GET с проверкой каждого перехода. */
async function download(ctx: Ctx, raw: string): Promise<Response> {
  let url = raw;
  for (let hop = 0; hop < 4; hop++) {
    const u = safeUrl(url);
    if (!u) throw new Error("ссылка не годится");
    const res = await ctx.fetch(u.href, { redirect: "manual", signal: AbortSignal.timeout(120_000) });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!next) {
      if (!res.ok || !res.body) throw new Error(`ссылка не открылась (HTTP ${res.status})`);
      return res;
    }
    await res.body?.cancel();
    url = new URL(next, u).href;
  }
  throw new Error("слишком много переходов по ссылке");
}

/** Поток с пределом размера. */
function limited(res: Response, max: number): Readable {
  let n = 0;
  const cap = new Transform({
    transform(chunk, _enc, cb) {
      n += chunk.length;
      cb(n > max ? new Error("файл слишком большой") : null, chunk);
    },
  });
  const src = Readable.fromWeb(res.body as any);
  src.on("error", (e) => cap.destroy(e));
  return src.pipe(cap);
}

async function fromSubtitles(ctx: Ctx, v: FoundVideo): Promise<VideoText> {
  if (!v.subtitles.length) return { text: null, from: null, note: "у ролика нет субтитров" };
  const rank = (lang: string) => (LANGS.findIndex((l) => l.test(lang)) + LANGS.length + 1) % (LANGS.length + 1);
  const sorted = [...v.subtitles].sort((a, b) => rank(a.lang) - rank(b.lang));
  const chunks: Buffer[] = [];
  for await (const c of limited(await download(ctx, sorted[0]!.url), MAX_VTT_BYTES)) chunks.push(c as Buffer);
  const text = vttText(Buffer.concat(chunks).toString("utf8"));
  return text ? { text, from: "subtitles", note: null } : { text: null, from: null, note: "субтитры пустые" };
}

async function fromAudio(ctx: Ctx, v: FoundVideo): Promise<VideoText> {
  if (!v.mediaUrl) return { text: null, from: null, note: "сборщик не дал ссылку на видео" };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), TMP));
  try {
    const video = path.join(dir, "video.mp4");
    const audio = path.join(dir, "audio.mp3");
    const res = await download(ctx, v.mediaUrl);
    if (!/^(video|audio)\/|octet-stream/i.test(res.headers.get("content-type") ?? "")) throw new Error("по ссылке не видео");
    await pipeline(limited(res, MAX_MEDIA_BYTES), fs.createWriteStream(video));
    const a = await ctx.extractAudio(video, audio, 64);
    fs.rmSync(video, { force: true });
    if (!a.ok) return { text: null, from: null, note: a.noAudio ? "в ролике нет звука" : a.reason };
    if (fs.statSync(audio).size > TRANSCRIBE_MAX_BYTES) throw new Error("звук больше 25 МБ");
    const { text } = await transcribe(ctx, audio, getSection(ctx, "models").transcribe);
    return text ? { text, from: "audio", note: null } : { text: null, from: null, note: "в ролике нет речи" };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- обложки: ссылки Площадок живут несколько дней, поэтому картинка лежит на диске, пока жив выпуск (тикет 42)

const MAX_COVER_BYTES = 3 * 1024 * 1024;
const coverPath = (ctx: Ctx, videoId: number) => path.join(ctx.config.dataDir, "ideas-covers", String(videoId));

export const hasCover = (ctx: Ctx, videoId: number) => fs.existsSync(coverPath(ctx, videoId));

export function removeCover(ctx: Ctx, videoId: number): void {
  fs.rmSync(coverPath(ctx, videoId), { force: true });
}

/** Вид — по первым байтам: HEIC и прочее не принимают ни ИИ, ни браузеры. */
export function imageMime(b: Buffer): AiImage["mime"] | null {
  const ascii = (from: number, to: number) => b.subarray(from, to).toString("latin1");
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (ascii(1, 4) === "PNG") return "image/png";
  if (ascii(0, 4) === "GIF8") return "image/gif";
  return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP" ? "image/webp" : null;
}

export function readCover(ctx: Ctx, videoId: number): { mime: AiImage["mime"]; bytes: Buffer } | null {
  if (!hasCover(ctx, videoId)) return null;
  const bytes = fs.readFileSync(coverPath(ctx, videoId));
  const mime = imageMime(bytes);
  return mime && { mime, bytes };
}

/** Скачать обложку. Не вышло — выпуск обходится без неё. */
export async function fetchCover(ctx: Ctx, url: string | null): Promise<Buffer | null> {
  if (!url) return null;
  try {
    const chunks: Buffer[] = [];
    for await (const c of limited(await download(ctx, url), MAX_COVER_BYTES)) chunks.push(c as Buffer);
    const b = Buffer.concat(chunks);
    return imageMime(b) ? b : null;
  } catch (e) {
    ctx.log(`Подборка: обложка не скачана: ${(e as Error).message}`);
    return null;
  }
}

export function putCover(ctx: Ctx, videoId: number, b: Buffer): void {
  try {
    fs.mkdirSync(path.dirname(coverPath(ctx, videoId)), { recursive: true });
    fs.writeFileSync(coverPath(ctx, videoId), b);
  } catch (e) {
    ctx.log(`Подборка: обложка ролика ${videoId} не сохранена: ${(e as Error).message}`);
  }
}

/** Скачать и сохранить обложку, если её ещё нет. */
export async function saveCover(ctx: Ctx, videoId: number, url: string | null): Promise<void> {
  if (hasCover(ctx, videoId)) return;
  const b = await fetchCover(ctx, url);
  if (b) putCover(ctx, videoId, b);
}

/** Текст ролика. Не вышло — ролик остаётся в выпуске, причина в note. С YouTube звук не скачиваем (тикет 19). */
export async function videoText(ctx: Ctx, v: FoundVideo): Promise<VideoText> {
  if (v.source === "youtube") return { text: null, from: null, note: "ролики YouTube — без расшифровки" };
  try {
    return v.source === "tiktok" ? await fromSubtitles(ctx, v) : await fromAudio(ctx, v);
  } catch (e) {
    return { text: null, from: null, note: `текст не получен: ${(e as Error).message}`.slice(0, 200) };
  }
}

/** Папки звука, оставшиеся после обрыва службы посреди выпуска. */
export function removeLeftovers(): number {
  const old = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(TMP));
  for (const n of old) fs.rmSync(path.join(os.tmpdir(), n), { recursive: true, force: true });
  return old.length;
}
