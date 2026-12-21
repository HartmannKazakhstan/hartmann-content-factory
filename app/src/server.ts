import fs from "node:fs";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import type { Config } from "./config.ts";
import { schemaVersion, type Db } from "./db/index.ts";

export async function buildServer(config: Config, db: Db): Promise<FastifyInstance> {
  const app = Fastify({ logger: process.env.NODE_ENV === "test" ? false : { level: "info" } });

  // Проверка живости: её дергает скрипт обновления сервера после перезапуска.
  app.get("/api/health", async () => ({
    ok: true,
    build: config.buildId,
    schema: schemaVersion(db),
  }));

  // Статика панели (на сервере её позже будет отдавать nginx — тикет 24).
  if (fs.existsSync(config.publicDir)) {
    await app.register(fastifyStatic, { root: config.publicDir });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.code(404).send({ error: "not_found" });
      return reply.sendFile("index.html");
    });
  }
  return app;
}
