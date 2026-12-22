// Общее для маршрутов: cookie, кто вошёл, проверка прав, защита от чужих сайтов.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../services/context.ts";
import { UserError, resolveSession, type Meta, type PersonRow } from "../services/people.ts";

export const SESSION_COOKIE = "cf_session";
export const CHALLENGE_COOKIE = "cf_login";

declare module "fastify" {
  interface FastifyRequest {
    person: PersonRow | null;
    sessionId: number | null;
    cookies: Record<string, string>;
  }
}

export const str = (v: unknown): string => (typeof v === "string" ? v : "");

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        /* битый cookie пропускаем */
      }
    }
  }
  return out;
}

export function setCookie(reply: FastifyReply, ctx: Ctx, name: string, value: string, maxAgeMs: number) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
  ];
  if (ctx.config.cookieSecure) parts.push("Secure");
  reply.header("set-cookie", [...([reply.getHeader("set-cookie")].flat().filter(Boolean) as string[]), parts.join("; ")]);
}

export function clearCookie(reply: FastifyReply, ctx: Ctx, name: string) {
  setCookie(reply, ctx, name, "", 0);
}

export function meta(req: FastifyRequest): Meta {
  return { ip: req.ip, userAgent: String(req.headers["user-agent"] ?? "") };
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
  if (!req.person) return reply.code(401).send({ error: "unauthorized" });
}

export async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
  if (!req.person) return reply.code(401).send({ error: "unauthorized" });
  if (req.person.role !== "admin") return reply.code(403).send({ error: "forbidden" });
}

export function installHttp(app: FastifyInstance, ctx: Ctx) {
  app.decorateRequest("person", null);
  app.decorateRequest("sessionId", null);
  app.decorateRequest("cookies", null as unknown as Record<string, string>);

  app.addHook("onRequest", async (req, reply) => {
    req.cookies = parseCookies(req.headers.cookie);
    if (!req.url.startsWith("/api/")) return;

    // Меняющие запросы — только JSON и только со своей страницы (форма с чужого сайта так не умеет).
    // Загрузка Видео по tus (тикет 20) шлёт сам файл; вход и владельца там проверяет onIncomingRequest.
    const tus = req.url === "/api/uploads" || req.url.startsWith("/api/uploads/");
    if (req.method !== "GET" && req.method !== "HEAD") {
      const ct = String(req.headers["content-type"] ?? "");
      if (!tus && !ct.startsWith("application/json")) return reply.code(415).send({ error: "json_only" });
      const origin = req.headers.origin;
      if (origin) {
        let host = "";
        try {
          host = new URL(origin).host;
        } catch {
          /* пусто */
        }
        // «content.mydash.asia.» (с точкой в конце) — тот же сайт: nginx отдаёт Host уже без точки.
        const bare = (h: string) => h.toLowerCase().replace(/\.(?=:\d+$|$)/, "");
        if (bare(host) !== bare(String(req.headers.host ?? ""))) return reply.code(403).send({ error: "bad_origin" });
      }
    }

    const token = req.cookies[SESSION_COOKIE];
    if (token) {
      const s = resolveSession(ctx, token, meta(req));
      if (s) {
        req.person = s.person;
        req.sessionId = s.sessionId;
      }
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof UserError) return reply.code(err.status).send({ error: err.code, message: err.message });
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: "bad_request", message: e.message });
    req.log.error(err);
    return reply.code(500).send({ error: "internal", message: "Внутренняя ошибка сервиса" });
  });
}
