import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { checkProbe } from "../domain/intake.ts";
import path from "node:path";
import type { Config } from "../config.ts";
import type { Db } from "../db/index.ts";
import type { Ctx, FrameResult } from "./context.ts";
import { SecretStore } from "./secrets.ts";
import { FakeTelegram, HttpTelegram } from "./telegram.ts";

/** Контекст по умолчанию для службы: настоящие часы, fetch, Telegram (или заглушка при TELEGRAM_FAKE=1). */
export function createCtx(config: Config, db: Db, overrides: Partial<Ctx> = {}): Ctx {
  const secrets =
    overrides.secrets ?? new SecretStore(config.envFile, path.join(config.backupsDir, "env"), process.env);
  const telegram =
    overrides.telegram ??
    (config.telegramFake
      ? new FakeTelegram()
      : new HttpTelegram(config.telegramApiUrl, () => secrets.get("TELEGRAM_BOT_TOKEN")));
  return {
    db,
    config,
    now: () => new Date(),
    telegram,
    secrets,
    fetch: (...a) => fetch(...a),
    runCommand: (cmd) =>
      new Promise((resolve) => {
        const p = spawn(cmd, { shell: true, timeout: 30_000 });
        let output = "";
        p.stdout.on("data", (d) => (output += d));
        p.stderr.on("data", (d) => (output += d));
        p.on("close", (code) => resolve({ ok: code === 0, output }));
        p.on("error", (e) => resolve({ ok: false, output: e.message }));
      }),
    log: (msg, extra) => console.log(msg, extra ?? ""),
    probe: (file) =>
      new Promise((resolve) => {
        execFile(
          config.ffprobe,
          ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
          { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 },
          (err, stdout) => {
            if (err && !stdout) {
              const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
              return resolve({ ok: false, reason: missing ? "на сервере нет ffprobe" : "файл не читается как видео" });
            }
            try {
              resolve(checkProbe(JSON.parse(stdout)));
            } catch {
              resolve({ ok: false, reason: "файл не читается как видео" });
            }
          },
        );
      }),
    extractAudio: (file, out, kbps) =>
      new Promise((resolve) => {
        // Моно, 16 кГц, mp3: ~0,5 МБ на минуту при 64 кбит/с — влезает в лимит расшифровки 25 МБ.
        execFile(
          config.ffmpeg,
          ["-v", "error", "-y", "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-b:a", `${kbps}k`, "-f", "mp3", out],
          { timeout: 10 * 60_000, maxBuffer: 4 * 1024 * 1024 },
          (err, _stdout, stderr) => {
            if (!err) return resolve({ ok: true });
            if ((err as NodeJS.ErrnoException).code === "ENOENT") return resolve({ ok: false, noAudio: false, reason: "на сервере нет ffmpeg" });
            const msg = String(stderr || err.message);
            if (/does not contain any stream|Output file .* does not contain|matches no streams/i.test(msg)) {
              return resolve({ ok: false, noAudio: true, reason: "в Видео нет звука" });
            }
            resolve({ ok: false, noAudio: false, reason: `ffmpeg: ${msg.trim().split("\n").pop()?.slice(0, 200)}` });
          },
        );
      }),
    extractFrame: (file, out, atSec) => {
      // Кадр с поворотом как у телефона (ffmpeg поворачивает сам), длинная сторона — до 640 px, JPEG ~30–60 КБ.
      // Один поток: VPS — 1 vCPU, а ffmpeg живёт в лимите памяти службы (у веба — 256 МБ).
      const run = (at: number) =>
        new Promise<FrameResult>((resolve) => {
          execFile(
            config.ffmpeg,
            ["-v", "error", "-y", "-threads", "1", "-ss", at.toFixed(2), "-i", file, "-frames:v", "1", "-an",
              "-vf", "scale='if(gt(iw,ih),min(640,iw),-2)':'if(gt(iw,ih),-2,min(640,ih))'", "-q:v", "4", "-f", "mjpeg", out],
            { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
            (err, _stdout, stderr) => {
              if (err && (err as NodeJS.ErrnoException).code === "ENOENT") return resolve({ ok: false, reason: "на сервере нет ffmpeg" });
              let size = 0;
              try {
                size = fs.statSync(out).size;
              } catch {
                /* кадра нет */
              }
              if (!err && size > 0) return resolve({ ok: true });
              resolve({ ok: false, reason: `ffmpeg: ${String(stderr || err?.message || "пустой кадр").trim().split("\n").pop()?.slice(0, 200)}` });
            },
          );
        });
      // Если метка дальше конца файла — кадр пустой; тогда берём самый первый.
      return run(atSec).then((r) => (r.ok || atSec === 0 || r.reason === "на сервере нет ffmpeg" ? r : run(0)));
    },
    encrypt: (input, output, recipientsFile) =>
      new Promise((resolve) => {
        // age -R <файл с открытыми ключами>: расшифровать может только владелец закрытого ключа (его на сервере нет).
        execFile(config.age, ["-R", recipientsFile, "-o", output, input], { timeout: 10 * 60_000 }, (err, _stdout, stderr) => {
          if (!err) return resolve({ ok: true });
          if ((err as NodeJS.ErrnoException).code === "ENOENT") return resolve({ ok: false, reason: "на сервере нет программы age" });
          resolve({ ok: false, reason: `age: ${String(stderr || err.message).trim().split("\n").pop()?.slice(0, 200)}` });
        });
      }),
    freeDisk: () => {
      // Место там, куда пишутся загрузки (обычно тот же диск, что и данные).
      for (const dir of [config.uploadsDir, config.dataDir]) {
        try {
          const s = fs.statfsSync(dir);
          return s.bavail * s.bsize;
        } catch {
          /* папки ещё нет — смотрим следующую */
        }
      }
      return null;
    },
    ...overrides,
  };
}
