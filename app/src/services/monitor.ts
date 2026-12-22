// Мониторинг без внешних сервисов (тикет 24). Работник раз в 5 мин проверяет службы, Redis, Bot API,
// память и диск; веб раз в минуту проверяет самого работника. Уведомление Админам — только при смене
// состояния (сбой / восстановлено), чтобы не засыпать Telegram одним и тем же.
import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { iso, type Ctx } from "./context.ts";
import { notifyAdmins } from "./people.ts";
import { getSection } from "./settings.ts";

export type CheckResult = { id: string; label: string; ok: boolean; detail: string };

/** Как смотреть на сервер. На сервере — настоящие команды, в автотестах — заглушка. */
export type Probe = {
  /** `systemctl is-active <name>`: active, inactive, failed, activating… */
  serviceState(name: string): Promise<string>;
  redisPing(): Promise<boolean>;
  /** Код ответа HTTP или null, если не ответил. */
  httpStatus(url: string): Promise<number | null>;
  memory(): { availableMb: number; swapUsedMb: number };
  disk(path: string): { freeGb: number; freePct: number };
};

/** Пороги. Порог свободного места на диске (ГБ) задаётся в Настройках → «Хранение и копии» (тикет 26). */
export const LIMITS = { minAvailableMb: 150, maxSwapUsedMb: 1024, minDiskFreeGb: 3, minDiskFreePct: 10 };

/** Порядок строк в панели. */
export const CHECK_ORDER = ["content-web", "content-worker", "telegram-bot-api", "redis-server", "nginx", "memory", "disk"];

const state = async (probe: Probe, name: string) => {
  const s = await probe.serviceState(name);
  return { active: s === "active", text: s === "active" ? "работает" : `служба ${s || "не отвечает"}` };
};

/** Проверки работника (всё, кроме него самого). */
export async function workerChecks(ctx: Ctx, probe: Probe): Promise<CheckResult[]> {
  const out: CheckResult[] = [];

  const web = await state(probe, "content-web");
  let webDetail = web.text;
  let webOk = web.active;
  if (web.active) {
    const code = await probe.httpStatus(`http://127.0.0.1:${ctx.config.port}/api/health`);
    webOk = code === 200;
    if (!webOk) webDetail = code === null ? "служба запущена, но панель не отвечает" : `панель отвечает ошибкой ${code}`;
  }
  out.push({ id: "content-web", label: "Панель и бот (content-web)", ok: webOk, detail: webDetail });

  // Bot API нужен только после ввода api_id/api_hash (экран «Ключи»); до этого бот ходит в облачный.
  if (ctx.secrets.has("TELEGRAM_API_ID") && ctx.secrets.has("TELEGRAM_API_HASH")) {
    const b = await state(probe, "telegram-bot-api");
    let ok = b.active;
    let detail = b.text;
    if (b.active && (await probe.httpStatus(`${ctx.config.botApiLocalUrl}/`)) === null) {
      ok = false;
      detail = "служба запущена, но не отвечает";
    }
    out.push({ id: "telegram-bot-api", label: "Локальный Bot API", ok, detail });
  }

  const r = await state(probe, "redis-server");
  const pong = r.active && (await probe.redisPing());
  out.push({ id: "redis-server", label: "Redis", ok: pong, detail: r.active && !pong ? "не отвечает на PING" : r.text });

  const n = await state(probe, "nginx");
  out.push({ id: "nginx", label: "nginx (вход снаружи)", ok: n.active, detail: n.text });

  const m = probe.memory();
  const memOk = m.availableMb >= LIMITS.minAvailableMb && m.swapUsedMb <= LIMITS.maxSwapUsedMb;
  out.push({
    id: "memory",
    label: "Память",
    ok: memOk,
    detail: `свободно ${m.availableMb} МБ, swap занят ${m.swapUsedMb} МБ` +
      (memOk ? "" : ` (порог: свободно ≥ ${LIMITS.minAvailableMb} МБ, swap ≤ ${LIMITS.maxSwapUsedMb} МБ)`),
  });

  const d = probe.disk(ctx.config.dataDir);
  const minGb = getSection(ctx, "storage").lowDiskGb;
  const diskOk = d.freeGb >= minGb && d.freePct >= LIMITS.minDiskFreePct;
  out.push({
    id: "disk",
    label: "Диск",
    ok: diskOk,
    detail: `свободно ${d.freeGb} ГБ (${d.freePct}%)` + (diskOk ? "" : ` (порог: ≥ ${minGb} ГБ и ≥ ${LIMITS.minDiskFreePct}%)`),
  });
  return out;
}

/** Проверка веба: жив ли работник (сам себя он проверить не может). */
export async function webChecks(_ctx: Ctx, probe: Probe): Promise<CheckResult[]> {
  const w = await state(probe, "content-worker");
  return [{ id: "content-worker", label: "Работник (content-worker)", ok: w.active, detail: w.text }];
}

/** Сбой подтверждается повторной проверкой через confirmMs — короткий сбой при перезапуске не тревожит. */
export async function runChecks(
  collect: () => Promise<CheckResult[]>,
  confirmMs: number,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<CheckResult[]> {
  const first = await collect();
  if (first.every((c) => c.ok) || confirmMs <= 0) return first;
  await sleep(confirmMs);
  return collect();
}

type Row = { id: string; label: string; ok: number; detail: string; since: string; checked_at: string };

/** Записать результаты; при смене состояния — Уведомление Админам (в панели и в Telegram). */
export async function recordChecks(ctx: Ctx, results: CheckResult[]): Promise<{ alerts: string[] }> {
  const now = iso(ctx.now());
  const alerts: string[] = [];
  for (const r of results) {
    const prev = ctx.db.prepare("SELECT * FROM monitor_checks WHERE id = ?").get(r.id) as Row | undefined;
    const changed = !prev ? !r.ok : (prev.ok === 1) !== r.ok;
    ctx.db
      .prepare(
        `INSERT INTO monitor_checks (id, label, ok, detail, since, checked_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET label = excluded.label, ok = excluded.ok, detail = excluded.detail,
           checked_at = excluded.checked_at, since = CASE WHEN monitor_checks.ok = excluded.ok THEN monitor_checks.since ELSE excluded.since END`,
      )
      .run(r.id, r.label, r.ok ? 1 : 0, r.detail, now, now);
    if (!changed) continue;
    if (r.ok) {
      alerts.push(`ok:${r.id}`);
      await notifyAdmins(ctx, "monitor_ok", `Восстановлено: ${r.label}`, r.detail, "✅", { ref: r.id });
    } else {
      alerts.push(`fail:${r.id}`);
      await notifyAdmins(ctx, "monitor_fail", `Сбой на сервере: ${r.label}`, `${r.detail}\nПодробности — в панели, блок «Сервер».`, "⚠️", { ref: r.id });
    }
  }
  return { alerts };
}

export type MonitorView = {
  enabled: boolean;
  lastCheckAt: string | null;
  checks: { id: string; label: string; ok: boolean; detail: string; since: string; checkedAt: string }[];
};

export function monitorView(ctx: Ctx): MonitorView {
  const rows = ctx.db.prepare("SELECT * FROM monitor_checks").all() as Row[];
  rows.sort((a, b) => CHECK_ORDER.indexOf(a.id) - CHECK_ORDER.indexOf(b.id));
  // «Последняя проверка» — проход работника (веб проверяет только его самого).
  const workerRows = rows.filter((r) => r.id !== "content-worker");
  const last = workerRows.reduce<string | null>((m, r) => (m && m > r.checked_at ? m : r.checked_at), null);
  return {
    enabled: ctx.config.monitor,
    lastCheckAt: last,
    checks: rows.map((r) => ({ id: r.id, label: r.label, ok: r.ok === 1, detail: r.detail, since: r.since, checkedAt: r.checked_at })),
  };
}

// ---------- настоящие проверки на сервере (Linux)

export function systemProbe(): Probe {
  return {
    serviceState: (name) =>
      new Promise((resolve) => {
        execFile("systemctl", ["is-active", name], { timeout: 10_000 }, (_err, stdout) => resolve(String(stdout).trim() || "unknown"));
      }),
    redisPing: () =>
      new Promise((resolve) => {
        const s = net.createConnection({ host: "127.0.0.1", port: 6379 });
        let buf = "";
        const done = (ok: boolean) => {
          s.destroy();
          resolve(ok);
        };
        s.setTimeout(5_000, () => done(false));
        s.on("connect", () => s.write("PING\r\n"));
        s.on("data", (d) => {
          buf += d;
          if (buf.includes("\r\n")) done(buf.startsWith("+PONG"));
        });
        s.on("error", () => done(false));
      }),
    httpStatus: async (url) => {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
        await res.arrayBuffer().catch(() => {});
        return res.status;
      } catch {
        return null;
      }
    },
    memory: () => {
      const info: Record<string, number> = {};
      for (const line of fs.readFileSync("/proc/meminfo", "utf8").split("\n")) {
        const m = /^(\w+):\s+(\d+)/.exec(line);
        if (m) info[m[1]!] = Number(m[2]);
      }
      const kb = (k: string) => info[k] ?? 0;
      return { availableMb: Math.round(kb("MemAvailable") / 1024), swapUsedMb: Math.round((kb("SwapTotal") - kb("SwapFree")) / 1024) };
    },
    disk: (p) => {
      const s = fs.statfsSync(p);
      const free = s.bavail * s.bsize;
      return { freeGb: Math.round((free / 1024 ** 3) * 10) / 10, freePct: Math.round((s.bavail / s.blocks) * 100) };
    },
  };
}
