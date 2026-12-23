// Заметки и Сценарии (тикет 46). Видят все вошедшие; правит автор Заметки или Админ.
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../services/context.ts";
import {
  createNote,
  deleteNote,
  listNotes,
  moreScenarios,
  noteView,
  parseText,
  parseVoiceUpload,
  setScenarioStatus,
  staleAnswer,
  upcomingNotes,
  updateNote,
  VOICE_MAX_BYTES,
} from "../services/notes.ts";
import { requireAuth } from "./http.ts";

const idOf = (req: { params: unknown }) => Number((req.params as { id: string }).id);

export function noteRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/api/notes", { preHandler: requireAuth }, async (req) => {
    const tab = (req.query as { tab?: string })?.tab === "archive" ? "archive" : "ahead";
    return listNotes(ctx, req.person!, tab);
  });

  // Для «К Заметке?» при загрузке: события сегодня и в ближайшие 14 дней.
  app.get("/api/notes/upcoming", { preHandler: requireAuth }, async () => ({ items: upcomingNotes(ctx).map((n) => ({ id: n.id, label: n.label })) }));

  app.get("/api/notes/:id", { preHandler: requireAuth }, async (req) => noteView(ctx, req.person!, idOf(req)));

  /** Разобрать текст: ИИ достаёт дату события и суть — панель показывает карточку подтверждения. */
  app.post("/api/notes/parse", { preHandler: requireAuth }, async (req) => parseText(ctx, String((req.body as any)?.text ?? "")));

  /** 🎤 из браузера: запись base64 (до 8 МБ) → расшифровка → разбор. Файл удаляется сразу. */
  app.post("/api/notes/voice", { preHandler: requireAuth, bodyLimit: Math.ceil((VOICE_MAX_BYTES * 4) / 3) + 4096 }, async (req) => {
    const b = (req.body ?? {}) as { audio?: string; mime?: string };
    return parseVoiceUpload(ctx, b.audio, b.mime);
  });

  app.post("/api/notes", { preHandler: requireAuth }, async (req) => {
    const b = (req.body ?? {}) as any;
    const n = createNote(ctx, req.person!, { text: b.text, day: b.day, language: b.language, remindDays: b.remindDays, source: "panel", voice: !!b.voice }, req.ip);
    return { id: n.id };
  });

  app.post("/api/notes/:id", { preHandler: requireAuth }, async (req) => {
    const b = (req.body ?? {}) as any;
    updateNote(ctx, req.person!, idOf(req), { text: b.text, day: b.day, remindDays: b.remindDays, language: b.language }, req.ip);
    return noteView(ctx, req.person!, idOf(req));
  });

  app.post("/api/notes/:id/delete", { preHandler: requireAuth }, async (req) => {
    deleteNote(ctx, req.person!, idOf(req), req.ip);
    return { ok: true };
  });

  app.post("/api/notes/:id/scenarios/more", { preHandler: requireAuth }, async (req) => {
    moreScenarios(ctx, req.person!, idOf(req), req.ip);
    return noteView(ctx, req.person!, idOf(req));
  });

  app.post("/api/notes/:id/scenarios/rewrite", { preHandler: requireAuth }, async (req) => {
    staleAnswer(ctx, req.person!, idOf(req), true, req.ip);
    return noteView(ctx, req.person!, idOf(req));
  });

  app.post("/api/notes/:id/scenarios/keep", { preHandler: requireAuth }, async (req) => {
    staleAnswer(ctx, req.person!, idOf(req), false, req.ip);
    return noteView(ctx, req.person!, idOf(req));
  });

  app.post("/api/scenarios/:id/status", { preHandler: requireAuth }, async (req) => {
    setScenarioStatus(ctx, req.person!, idOf(req), (req.body as any)?.status, req.ip);
    return { ok: true };
  });
}
