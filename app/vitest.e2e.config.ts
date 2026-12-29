import { defineConfig } from "vitest/config";

// Проверки в браузере (тикет 51): отдельно от автотестов, после `npm run build` — им нужна собранная панель.
export default defineConfig({
  test: { include: ["e2e/**/*.e2e.ts"], environment: "node", env: { NODE_ENV: "test" }, testTimeout: 60_000, hookTimeout: 60_000 },
});
