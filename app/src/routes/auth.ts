// Установка, вход, коды, сброс пароля, «Мои входы».
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AUTH, describeDevice } from "../domain/auth.ts";
import { keyValueProblem } from "../domain/keys.ts";
import { audit } from "../services/audit.ts";
import { iso, type Ctx } from "../services/context.ts";
import {
  UserError,
  actorOf,
  createLogin,
  endAllSessions,
  endSession,
  linkInfo,
  listSessions,
  passwordLogin,
  requestReset,
  resetPassword,
  setupDone,
  setupFirstAdmin,
  verifyLoginCode,
  type PersonRow,
} from "../services/people.ts";
import { checkSetupCode, finishSetupIfDone } from "../services/setup.ts";
import { queueSize } from "../services/approval.ts";
import { SESSION_COOKIE, CHALLENGE_COOKIE, clearCookie, meta, requireAuth, setCookie, str } from "./http.ts";

export function personView(p: PersonRow) {
  return { id: p.id, name: p.display_name, role: p.role, login: p.login, publishMode: p.publish_mode };
}

export function authRoutes(app: FastifyInstance, ctx: Ctx) {
  // ---- установка
  app.get("/api/setup/state", async () => {
    finishSetupIfDone(ctx);
    const me = await ctx.telegram.getMe();
    return { needed: !setupDone(ctx), botReady: me.ok, botUsername: me.ok ? me.username : null };
  });

  const setupGuard = (code: unknown) => {
    if (setupDone(ctx)) throw new UserError("Установка уже завершена", "setup_done", 409);
    if (!checkSetupCode(ctx, str(code))) throw new UserError("Неверный код установки", "bad_setup_code", 403);
  };

  app.post("/api/setup/check-code", async (req) => {
    setupGuard((req.body as any)?.setupCode);
    return { ok: true };
  });

  app.post("/api/setup/bot-token", async (req) => {
    const b = req.body as any;
    setupGuard(b?.setupCode);
    const token = str(b?.token).trim();
    const problem = keyValueProblem("TELEGRAM_BOT_TOKEN", token);
    if (problem) throw new UserError(problem);
    const me = await ctx.telegram.getMe(token);
    if (!me.ok) throw new UserError(`Telegram не принял токен: ${me.error}`);
    ctx.secrets.write("TELEGRAM_BOT_TOKEN", token, ctx.now());
    ctx.db
      .prepare(
        `INSERT INTO secrets_meta (name, set_at, set_by) VALUES ('TELEGRAM_BOT_TOKEN', ?, 'Установка')
         ON CONFLICT (name) DO UPDATE SET set_at = excluded.set_at, set_by = excluded.set_by`,
      )
      .run(iso(ctx.now()));
    audit(ctx, { id: null, name: "Установка", ip: req.ip }, "key_saved", "Ключ сохранён: Telegram — Токен бота (TELEGRAM_BOT_TOKEN)");
    ctx.onBotTokenChanged?.();
    return { ok: true, botUsername: me.username };
  });

  app.post("/api/setup/admin", async (req) => {
    const b = req.body as any;
    setupGuard(b?.setupCode);
    return setupFirstAdmin(ctx, { displayName: str(b?.displayName), login: str(b?.login), password: str(b?.password) }, req.ip);
  });

  // ---- вход
  app.post("/api/auth/login", async (req, reply) => {
    const b = req.body as any;
    const r = await passwordLogin(ctx, str(b?.login), str(b?.password), meta(req));
    if (r.kind === "session") {
      setCookie(reply, ctx, SESSION_COOKIE, r.token, AUTH.sessionMs);
      return { ok: true, person: personView(r.person) };
    }
    if (r.kind === "code") {
      setCookie(reply, ctx, CHALLENGE_COOKIE, r.challenge, AUTH.codeTtlMs);
      return { needCode: true };
    }
    if (r.kind === "locked") return reply.code(429).send({ error: "locked", until: r.until });
    return reply.code(401).send({ error: "bad_credentials", attemptsLeft: r.attemptsLeft });
  });

  app.post("/api/auth/code", async (req, reply) => {
    const challenge = req.cookies[CHALLENGE_COOKIE];
    if (!challenge) return reply.code(410).send({ error: "expired" });
    const r = verifyLoginCode(ctx, challenge, str((req.body as any)?.code), meta(req));
    if (r.kind === "session") {
      clearCookie(reply, ctx, CHALLENGE_COOKIE);
      setCookie(reply, ctx, SESSION_COOKIE, r.token, AUTH.sessionMs);
      return { ok: true, person: personView(r.person) };
    }
    if (r.kind === "expired") {
      clearCookie(reply, ctx, CHALLENGE_COOKIE);
      return reply.code(410).send({ error: "expired" });
    }
    return reply.code(401).send({ error: "bad_code", attemptsLeft: r.attemptsLeft });
  });

  app.post("/api/auth/logout", async (req, reply) => {
    if (req.sessionId) {
      endSession(ctx, req.sessionId);
      audit(ctx, actorOf(req.person!, req.ip), "logout", "Выход из панели");
    }
    clearCookie(reply, ctx, SESSION_COOKIE);
    return { ok: true };
  });

  app.post("/api/auth/forgot", async (req) => {
    await requestReset(ctx, str((req.body as any)?.login));
    return { ok: true };
  });

  app.get("/api/auth/link", async (req, reply) => {
    const info = linkInfo(ctx, str((req.query as any)?.t));
    if (!info) return reply.code(410).send({ error: "link_invalid" });
    return info;
  });

  app.post("/api/auth/reset", async (req) => {
    const b = req.body as any;
    await resetPassword(ctx, str(b?.token), str(b?.password), req.ip);
    return { ok: true };
  });

  app.post("/api/auth/create-login", async (req, reply) => {
    const b = req.body as any;
    const r = await createLogin(ctx, str(b?.token), str(b?.login), str(b?.password), meta(req));
    setCookie(reply, ctx, SESSION_COOKIE, r.token, AUTH.sessionMs);
    return { ok: true, person: personView(r.person) };
  });

  app.get("/api/me", async (req, reply) => {
    if (!req.person) return reply.code(401).send({ error: "unauthorized" });
    const unread = ctx.db
      .prepare("SELECT COUNT(*) AS n FROM notifications WHERE person_id = ? AND read_at IS NULL")
      .get(req.person.id) as { n: number };
    return { person: personView(req.person), unreadNotifications: unread.n, approvalQueue: req.person.role === "admin" ? queueSize(ctx) : 0 };
  });

  // ---- «Мои входы»
  app.get("/api/sessions", { preHandler: requireAuth }, async (req) => {
    return listSessions(ctx, req.person!.id).map((s) => ({
      id: s.id,
      device: describeDevice(s.user_agent),
      ip: s.ip,
      createdAt: s.created_at,
      lastSeenAt: s.last_seen_at,
      current: s.id === req.sessionId,
    }));
  });

  app.post("/api/sessions/:id/end", { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as any).id);
    const own = listSessions(ctx, req.person!.id).find((s) => s.id === id);
    if (!own) throw new UserError("Такого входа нет", "not_found", 404);
    endSession(ctx, id);
    audit(ctx, actorOf(req.person!, req.ip), "session_ended", `Завершён вход: ${describeDevice(own.user_agent)}, ${own.ip}`);
    return { ok: true, self: id === req.sessionId };
  });

  app.post("/api/sessions/end-all", { preHandler: requireAuth }, async (req: FastifyRequest, reply: FastifyReply) => {
    const n = endAllSessions(ctx, req.person!.id);
    audit(ctx, actorOf(req.person!, req.ip), "logout_everywhere", `«Выйти на всех устройствах»: завершено входов ${n}`);
    clearCookie(reply, ctx, SESSION_COOKIE);
    return { ok: true, ended: n };
  });
}
