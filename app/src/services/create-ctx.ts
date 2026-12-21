import { spawn } from "node:child_process";
import path from "node:path";
import type { Config } from "../config.ts";
import type { Db } from "../db/index.ts";
import type { Ctx } from "./context.ts";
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
    ...overrides,
  };
}
