import { describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { loadConfig } from "../src/config.ts";
import { migrate, openDb } from "../src/db/index.ts";
import { FakeAdapter } from "../src/platforms/adapter.ts";

describe("веб-служба", () => {
  it("/api/health отвечает сборкой и версией базы", async () => {
    const db = openDb(":memory:");
    migrate(db);
    const app = await buildServer(
      { ...loadConfig({ DATABASE_PATH: ":memory:", TELEGRAM_FAKE: "1", ENV_FILE: "/нет/.env" }), publicDir: "/нет", buildId: "test" },
      db,
    );
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, build: "test" });
    await app.close();
  });
});

describe("заглушка Площадки", () => {
  it("отвечает по сценарию и ничего не отправляет наружу", async () => {
    const yt = new FakeAdapter("youtube", [{ ok: false, error: "квота", accessExpired: false }]);
    const input = { videoPath: "a.mp4", size: 1, durationSec: 10, width: 1080, height: 1920, videoUrl: "https://x/v.mp4", telegramFileId: null, title: "", text: "x", hashtags: [] };
    expect((await yt.publish(input)).ok).toBe(false);
    expect(await yt.publish(input)).toMatchObject({ ok: true });
    expect(yt.calls).toHaveLength(2);
  });
});
