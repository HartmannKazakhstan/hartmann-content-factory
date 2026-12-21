// Тикет 24 «Деплой»: мониторинг сервера и страницы /privacy, /terms.
import { describe, expect, it } from "vitest";
import { monitorView, recordChecks, runChecks, webChecks, workerChecks, type Probe } from "../src/services/monitor.ts";
import { ADMIN_TG, Browser, installAdmin, makeApp, makeCtx } from "./helpers.ts";

function fakeProbe(over: Partial<Probe> & { states?: Record<string, string> } = {}): Probe {
  const states = over.states ?? {};
  return {
    serviceState: async (n) => states[n] ?? "active",
    redisPing: async () => true,
    httpStatus: async () => 200,
    memory: () => ({ availableMb: 1300, swapUsedMb: 0 }),
    disk: () => ({ freeGb: 33, freePct: 69 }),
    ...over,
  };
}

describe("мониторинг", () => {
  it("всё работает — Уведомлений нет; Bot API не проверяется, пока не заданы api_id/api_hash", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    await installAdmin(t, app);
    const before = t.telegram.outbox.length;
    const r = await workerChecks(t.ctx, fakeProbe());
    expect(r.map((c) => c.id)).toEqual(["content-web", "redis-server", "nginx", "memory", "disk"]);
    expect(r.every((c) => c.ok)).toBe(true);
    expect((await recordChecks(t.ctx, r)).alerts).toEqual([]);
    expect(t.telegram.outbox.length).toBe(before);
  });

  it("служба остановлена — одно Уведомление о сбое, потом одно о восстановлении", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    await installAdmin(t, app);
    await recordChecks(t.ctx, await workerChecks(t.ctx, fakeProbe()));

    const down = fakeProbe({ states: { "redis-server": "inactive" } });
    t.advance(5 * 60_000);
    expect((await recordChecks(t.ctx, await workerChecks(t.ctx, down))).alerts).toEqual(["fail:redis-server"]);
    expect(t.telegram.lastTo(ADMIN_TG)!.text).toMatch(/^⚠️ Сбой на сервере: Redis\nслужба inactive/);
    // Сбой продолжается — повторно не шлём.
    t.advance(5 * 60_000);
    expect((await recordChecks(t.ctx, await workerChecks(t.ctx, down))).alerts).toEqual([]);

    t.advance(5 * 60_000);
    expect((await recordChecks(t.ctx, await workerChecks(t.ctx, fakeProbe()))).alerts).toEqual(["ok:redis-server"]);
    expect(t.telegram.lastTo(ADMIN_TG)!.text).toMatch(/^✅ Восстановлено: Redis/);
    const kinds = t.db.prepare("SELECT kind FROM notifications WHERE kind LIKE 'monitor%' ORDER BY id").all() as { kind: string }[];
    expect(kinds.map((k) => k.kind)).toEqual(["monitor_fail", "monitor_ok"]);
  });

  it("панель не отвечает, память и диск на пределе, Bot API молчит", async () => {
    const t = makeCtx({ env: { TELEGRAM_API_ID: "12345", TELEGRAM_API_HASH: "0123456789abcdef0123456789abcdef" } });
    const r = await workerChecks(
      t.ctx,
      fakeProbe({
        httpStatus: async () => null,
        memory: () => ({ availableMb: 90, swapUsedMb: 1500 }),
        disk: () => ({ freeGb: 1.2, freePct: 3 }),
      }),
    );
    const bad = Object.fromEntries(r.filter((c) => !c.ok).map((c) => [c.id, c.detail]));
    expect(Object.keys(bad)).toEqual(["content-web", "telegram-bot-api", "memory", "disk"]);
    expect(bad["content-web"]).toMatch(/не отвечает/);
    expect(bad.memory).toMatch(/свободно 90 МБ/);
  });

  it("веб проверяет работника; короткий сбой при перезапуске не тревожит", async () => {
    const t = makeCtx();
    let state = "activating";
    const probe = fakeProbe({ serviceState: async () => state });
    const sleeps: number[] = [];
    const r = await runChecks(() => webChecks(t.ctx, probe), 30_000, async (ms) => {
      sleeps.push(ms);
      state = "active";
    });
    expect(sleeps).toEqual([30_000]);
    expect(r).toEqual([{ id: "content-worker", label: "Работник (content-worker)", ok: true, detail: "работает" }]);
  });

  it("«последняя проверка» видна Админу в панели, Оператору — нет", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    const admin = await installAdmin(t, app);
    await recordChecks(t.ctx, await workerChecks(t.ctx, fakeProbe({ states: { nginx: "failed" } })));
    const r = await admin.get("/api/monitor");
    expect(r.status).toBe(200);
    expect(r.json.lastCheckAt).toBe("2026-12-21T09:00:00.000Z");
    expect(r.json.checks.find((c: any) => c.id === "nginx")).toMatchObject({ ok: false, detail: "служба failed" });
    expect(monitorView(t.ctx).checks).toHaveLength(5);
    expect((await new Browser(app).get("/api/monitor")).status).toBe(401);
  });
});

describe("страницы /privacy и /terms", () => {
  it("открываются без входа, на русском и английском, со ссылками YouTube", async () => {
    const t = makeCtx();
    const app = await makeApp(t);
    for (const [url, ru, en] of [
      ["/privacy", "Политика конфиденциальности", "Privacy Policy"],
      ["/terms", "Условия использования", "Terms of Service"],
    ]) {
      const res = await app.inject({ method: "GET", url: url! });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toMatch(/text\/html/);
      expect(res.body).toContain(ru);
      expect(res.body).toContain(en);
      expect(res.body).toContain("https://www.youtube.com/t/terms");
    }
    expect((await app.inject({ method: "GET", url: "/privacy" })).body).toContain("myaccount.google.com/permissions");
  });
});
