// Ключи: значения живут только в .env (права 600) и в памяти процесса. В базе — лишь «задан / когда».
import fs from "node:fs";
import path from "node:path";
import { KEY_NAMES, parseEnv, setEnvLine } from "../domain/keys.ts";

export class SecretStore {
  private values = new Map<string, string>();

  constructor(
    private envFile: string,
    private backupDir: string,
    initial: NodeJS.ProcessEnv = {},
  ) {
    for (const name of KEY_NAMES) {
      const v = initial[name];
      if (v) this.values.set(name, v);
    }
    this.reload();
  }

  /** systemd читает .env при старте; но если ключ записан позже (панелью) — берём из файла. */
  reload(): void {
    if (!fs.existsSync(this.envFile)) return;
    for (const [k, v] of Object.entries(parseEnv(fs.readFileSync(this.envFile, "utf8")))) {
      if (KEY_NAMES.has(k) && v) this.values.set(k, v);
    }
  }

  get(name: string): string | undefined {
    return this.values.get(name);
  }

  has(name: string): boolean {
    return !!this.values.get(name);
  }

  /** Копия .env → запись во временный файл (600) → атомарная замена. Возвращает путь копии. */
  write(name: string, value: string, stamp: Date): string | null {
    const before = fs.existsSync(this.envFile) ? fs.readFileSync(this.envFile, "utf8") : "";
    let backup: string | null = null;
    if (fs.existsSync(this.envFile)) {
      fs.mkdirSync(this.backupDir, { recursive: true, mode: 0o700 });
      backup = path.join(this.backupDir, `.env.${stamp.toISOString().replace(/[:.]/g, "-")}`);
      fs.copyFileSync(this.envFile, backup);
      fs.chmodSync(backup, 0o600);
      this.pruneBackups(20);
    }
    const tmp = `${this.envFile}.tmp-${process.pid}`;
    fs.mkdirSync(path.dirname(this.envFile), { recursive: true });
    fs.writeFileSync(tmp, setEnvLine(before, name, value), { mode: 0o600 });
    fs.renameSync(tmp, this.envFile);
    this.values.set(name, value);
    process.env[name] = value;
    return backup;
  }

  private pruneBackups(keep: number) {
    const files = fs
      .readdirSync(this.backupDir)
      .filter((f) => f.startsWith(".env."))
      .sort();
    for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.rmSync(path.join(this.backupDir, f));
  }
}
