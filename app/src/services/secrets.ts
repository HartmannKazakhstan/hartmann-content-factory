// Ключи: значения живут только в .env (права 600) и в памяти процесса. В базе — лишь «задан / когда».
import fs from "node:fs";
import path from "node:path";
import { KEY_NAMES, TOKEN_NAMES, parseEnv, setEnvLine } from "../domain/keys.ts";

const KNOWN = new Set([...KEY_NAMES, ...TOKEN_NAMES]);

export class SecretStore {
  private values = new Map<string, string>();

  private envFile: string;
  private backupDir: string;

  constructor(envFile: string, backupDir: string, initial: NodeJS.ProcessEnv = {}) {
    this.envFile = envFile;
    this.backupDir = backupDir;
    for (const name of KNOWN) {
      const v = initial[name];
      if (v) this.values.set(name, v);
    }
    this.reload();
  }

  /** systemd читает .env при старте; но если ключ записан позже (панелью) — берём из файла. */
  reload(): void {
    if (!fs.existsSync(this.envFile)) return;
    for (const [k, v] of Object.entries(parseEnv(fs.readFileSync(this.envFile, "utf8")))) {
      if (!KNOWN.has(k)) continue;
      if (v) this.values.set(k, v);
      else this.values.delete(k); // стёрто другой службой (отключение Площадки)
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

  /** Стереть значение (отключение Площадки): строка остаётся пустой, копия .env — как при записи. */
  clear(name: string, stamp: Date): void {
    if (!this.values.has(name)) return;
    this.write(name, "", stamp);
    this.values.delete(name);
    delete process.env[name];
  }

  private pruneBackups(keep: number) {
    const files = fs
      .readdirSync(this.backupDir)
      .filter((f) => f.startsWith(".env."))
      .sort();
    for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.rmSync(path.join(this.backupDir, f));
  }
}
