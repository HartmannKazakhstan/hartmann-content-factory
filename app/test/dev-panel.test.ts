import { createServer as httpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer } from "vite";
import { expect, it } from "vitest";
import config from "../vite.config.ts";

// Сервер сверяет Origin с Host. Если прокси `npm run dev:panel` подменит Host, войти в панель не получится.
it("прокси панели разработки оставляет Host браузера", async () => {
  const api = httpServer((req, res) => res.end(req.headers.host)).listen(0, "127.0.0.1");
  await new Promise((done) => api.once("listening", done));
  const target = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  const rule = config.server!.proxy!["/api"]!;
  const vite = await createServer({
    configFile: false,
    root: "web",
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true },
    server: { host: "127.0.0.1", port: 0, ws: false, watch: null, proxy: { "/api": typeof rule === "string" ? target : { ...rule, target } } },
  });
  try {
    await vite.listen();
    const { port } = vite.httpServer!.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: "POST" });
    expect(await res.text()).toBe(`127.0.0.1:${port}`);
  } finally {
    await vite.close();
    api.close();
  }
});
