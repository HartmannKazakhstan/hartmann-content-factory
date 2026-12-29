// Общее для автотестов: база в памяти, заглушки Telegram и fetch, часы, которые можно двигать.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, type Config } from "../src/config.ts";
import { migrate, openDb } from "../src/db/index.ts";
import { buildServer, createCtx } from "../src/server.ts";
import type { AudioResult, Ctx, FrameResult } from "../src/services/context.ts";
import { SecretStore } from "../src/services/secrets.ts";
import { FakeTelegram, linkIn } from "../src/services/telegram.ts";
import type { ProbeResult } from "../src/domain/intake.ts";

export type FetchCall = { url: string; init?: RequestInit };

export function makeCtx(opts: { env?: Record<string, string>; fetchReply?: (url: string) => { status: number; body: unknown } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-test-"));
  const config: Config = {
    ...loadConfig({ DATABASE_PATH: ":memory:", ENV_FILE: path.join(dir, ".env"), BACKUPS_DIR: path.join(dir, "backups"), PUBLIC_URL: "https://content.test" }),
    dataDir: dir,
    uploadsDir: path.join(dir, "uploads"),
    videosDir: path.join(dir, "videos"),
    publicDir: "/нет",
    buildId: "test",
    backupPubKey: path.join(dir, "backup.pub"),
  };
  fs.writeFileSync(config.backupPubKey, "age1testpublickey\n");
  const db = openDb(":memory:");
  migrate(db);
  const telegram = new FakeTelegram();
  let now = new Date("2026-12-21T09:00:00Z");
  const fetchCalls: FetchCall[] = [];
  const commands: string[] = [];
  // Проверка файла: по умолчанию «это видео HEVC/MOV»; тест может подменить ответ.
  const probe = { result: { ok: true, info: { container: "MOV", videoCodec: "HEVC", width: 1080, height: 1920, durationSec: 72 } } as ProbeResult, calls: [] as string[] };
  const disk = { free: 50 * 1024 ** 3 as number | null };
  // Звук из Видео (ffmpeg): по умолчанию — маленький mp3; тест может сказать «звука нет» или «ffmpeg нет».
  const audio = { result: { ok: true } as AudioResult, calls: [] as string[] };
  // Кадр для превью (ffmpeg): по умолчанию — маленький «JPEG»; тест может сказать «ffmpeg нет».
  const frame = { result: { ok: true } as FrameResult, calls: [] as { file: string; at: number }[] };
  // Шифрование копии (age): заглушка пишет заголовок age и сам архив как есть — тест «расшифровывает», отрезав заголовок.
  const encrypt = { reason: null as string | null, calls: [] as string[] };
  const ctx = createCtx(config, db, {
    now: () => now,
    telegram,
    secrets: new SecretStore(config.envFile, path.join(config.backupsDir, "env"), opts.env ?? {}),
    fetch: async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      const r = opts.fetchReply?.(String(url)) ?? { status: 200, body: {} };
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
    },
    runCommand: async (cmd) => {
      commands.push(cmd);
      return { ok: true, output: "" };
    },
    log: () => {},
    probe: async (file) => {
      probe.calls.push(file);
      return probe.result;
    },
    freeDisk: () => disk.free,
    extractAudio: async (file, out) => {
      audio.calls.push(file);
      if (audio.result.ok) fs.writeFileSync(out, "ID3 fake mp3");
      return audio.result;
    },
    encrypt: async (input, output, recipients) => {
      encrypt.calls.push(recipients);
      if (encrypt.reason) return { ok: false, reason: encrypt.reason };
      fs.writeFileSync(output, Buffer.concat([Buffer.from(FAKE_AGE_HEADER), fs.readFileSync(input)]));
      return { ok: true };
    },
    extractFrame: async (file, out, at) => {
      frame.calls.push({ file, at });
      if (frame.result.ok) fs.writeFileSync(out, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
      return frame.result;
    },
  });
  return {
    ctx,
    config,
    db,
    dir,
    telegram,
    fetchCalls,
    commands,
    probe,
    disk,
    audio,
    frame,
    encrypt,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

export type T = ReturnType<typeof makeCtx>;

/** Заголовок «зашифрованной» заглушкой копии (как у настоящего age, но с телом в открытом виде). */
export const FAKE_AGE_HEADER = "age-encryption.org/v1\n-> X25519 test\n--- fake\n";
export const fakeDecrypt = (b: Buffer) => b.subarray(FAKE_AGE_HEADER.length);

/** Панель поверх контекста: запросы как из браузера, cookie запоминаются. */
export async function makeApp(t: T) {
  const app = await buildServer(t.config, t.db, t.ctx);
  return app;
}

export class Browser {
  cookies: Record<string, string> = {};
  private app: Awaited<ReturnType<typeof makeApp>>;
  userAgent: string;
  constructor(app: Awaited<ReturnType<typeof makeApp>>, userAgent = "Mozilla/5.0 (Windows NT 10.0) Chrome/130") {
    this.app = app;
    this.userAgent = userAgent;
  }

  async req(method: "GET" | "POST", url: string, body?: unknown) {
    const res = await this.app.inject({
      method,
      url,
      headers: {
        "user-agent": this.userAgent,
        cookie: Object.entries(this.cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; "),
        ...(method === "POST" ? { "content-type": "application/json" } : {}),
      },
      payload: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
    });
    for (const c of [res.headers["set-cookie"]].flat().filter(Boolean) as string[]) {
      const [kv] = c.split(";");
      const [k, v] = kv!.split("=");
      if (/Max-Age=0/.test(c)) delete this.cookies[k!];
      else this.cookies[k!] = decodeURIComponent(v ?? "");
    }
    return { status: res.statusCode, json: res.json() as any };
  }
  get(url: string) {
    return this.req("GET", url);
  }
  post(url: string, body?: unknown) {
    return this.req("POST", url, body);
  }
}

export const tokenFrom = (url: string) => new URL(url).searchParams.get("t")!;
export const startPayload = (url: string) => new URL(url).searchParams.get("start")!;
export { linkIn };

export const ADMIN_TG = 5001;

/** Установка: код из файла, Админ, привязка Telegram. Возвращает браузер с входом Админа. */
export async function installAdmin(t: T, app: Awaited<ReturnType<typeof makeApp>>) {
  const { ensureSetupCode } = await import("../src/services/setup.ts");
  const file = ensureSetupCode(t.ctx)!;
  const setupCode = fs.readFileSync(file, "utf8").trim();
  const b = new Browser(app);
  const r = await b.post("/api/setup/admin", { setupCode, displayName: "Тимур", login: "timur", password: "очень-длинный-пароль" });
  if (r.status !== 200) throw new Error(JSON.stringify(r.json));
  const { handleUpdate } = await import("../src/services/bot.ts");
  await handleUpdate(t.ctx, t.telegram.makeUpdate({ id: ADMIN_TG, first_name: "Тимур" }, `/start ${startPayload(r.json.bindLink)}`));
  await loginAdmin(t, b);
  return b;
}

export async function loginAdmin(t: T, b: Browser, password = "очень-длинный-пароль") {
  const r = await b.post("/api/auth/login", { login: "timur", password });
  if (!r.json.needCode) throw new Error(JSON.stringify(r.json));
  const code = /(\d{6})/.exec(t.telegram.lastTo(ADMIN_TG)!.text)![1];
  const c = await b.post("/api/auth/code", { code });
  if (c.status !== 200) throw new Error(JSON.stringify(c.json));
}
