// Видео (тикет 27): загрузка по tus, новое Видео из панели, доска, архив, карточка, замена файла, просмотр файла.
import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import { getNote, linkVideo, videoNoteView } from "../services/notes.ts";
import { IntakeError, MB, PLATFORM_MAX_MB, normalizeChoice } from "../domain/intake.ts";
import { PLATFORM_NAMES } from "../domain/settings.ts";
import { PLATFORMS } from "../domain/types.ts";
import type { Ctx } from "../services/context.ts";
import { UserError } from "../services/people.ts";
import { getSection } from "../services/settings.ts";
import { UPLOADS_PATH, createTusServer, dropUpload, openUploads, takeUpload } from "../services/uploads.ts";
import {
  archive,
  board,
  createVideo,
  currentFile,
  deleteDraft,
  enabledPlatforms,
  fileFor,
  finishChoice,
  replaceFile,
  setComment,
  thumbFor,
  videoView,
  visibleVideo,
} from "../services/videos.ts";
import { changeLanguage, editText, retryTexts, rewritePlatform } from "../services/texts.ts";
import { approvalQueue, approve, keepTexts, reject, resubmit, rewriteByFile, saveProposal, sendToRework, withdraw } from "../services/approval.ts";
import { requireAuth, str } from "./http.ts";

const choiceOf = (ctx: Ctx, body: any, size: number) => {
  try {
    return normalizeChoice(body, enabledPlatforms(ctx), size, ctx.now());
  } catch (e) {
    if (e instanceof IntakeError) throw new UserError(e.message);
    throw e;
  }
};

/** Отдать кусок файла (Range): плеер карточки качает видео частями, не больше 4 МБ за ответ. */
const CHUNK = 4 * MB;

export async function videoRoutes(app: FastifyInstance, ctx: Ctx) {
  // ---------- tus: тело запроса не разбираем, отдаём как есть в @tus/server
  const tus = createTusServer(ctx);
  await app.register(async (sub) => {
    sub.addContentTypeParser("application/offset+octet-stream", (_req, _payload, done) => done(null));
    const handle = async (req: any, reply: any) => {
      if (req.method === "GET") return reply.code(405).send({ error: "method_not_allowed" });
      reply.hijack();
      await tus.handle(req.raw, reply.raw);
    };
    sub.all(UPLOADS_PATH, handle);
    sub.all(`${UPLOADS_PATH}/*`, handle);
  });

  // ---------- для формы загрузки
  app.get("/api/videos/intake", { preHandler: requireAuth }, async (req) => {
    const s = getSection(ctx, "platforms");
    return {
      maxUploadMb: getSection(ctx, "storage").maxUploadMb,
      platforms: PLATFORMS.filter((p) => s[p].enabled).map((p) => ({ id: p, name: PLATFORM_NAMES[p], maxMb: PLATFORM_MAX_MB[p] ?? null })),
      open: openUploads(ctx, req.person!),
    };
  });

  app.post("/api/videos/uploads/drop", { preHandler: requireAuth }, async (req) => {
    dropUpload(ctx, req.person!, str((req.body as any)?.id));
    return { ok: true };
  });

  // ---------- новое Видео из панели: тот же путь, что из бота, выбор уже сделан
  app.post("/api/videos", { preHandler: requireAuth }, async (req) => {
    const body = (req.body ?? {}) as any;
    const up = takeUpload(ctx, req.person!, body.uploadId);
    const choice = choiceOf(ctx, body, up.size);
    // «К Заметке?» (тикет 46): только существующая Заметка, иначе без привязки.
    const noteId = Number(body.noteId) > 0 && getNote(ctx, Number(body.noteId)) ? Number(body.noteId) : null;
    const v = createVideo(ctx, req.person!, { source: "panel", comment: str(body.comment), file: up, choice, ip: req.ip, noteId });
    up.done();
    return { id: v.id };
  });

  app.post("/api/videos/:id/note", { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as any).id);
    const n = Number((req.body as any)?.noteId);
    linkVideo(ctx, req.person!, id, n > 0 ? n : null, req.ip);
    return { ok: true };
  });

  app.get("/api/videos/board", { preHandler: requireAuth }, async (req) => board(ctx, req.person!));

  app.get("/api/videos/archive", { preHandler: requireAuth }, async (req) => {
    const q = req.query as Record<string, string>;
    return archive(ctx, req.person!, { status: q.status, author: Number(q.author) || undefined, q: q.q, before: Number(q.before) || undefined });
  });

  app.get("/api/videos/:id", { preHandler: requireAuth }, async (req) => {
    const view = videoView(ctx, req.person!, Number((req.params as any).id));
    return { ...view, note: videoNoteView(ctx, req.person!, { id: view.id, author_id: view.authorId }) };
  });

  app.post("/api/videos/:id/replace", { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as any).id);
    visibleVideo(ctx, req.person!, id);
    const up = takeUpload(ctx, req.person!, (req.body as any)?.uploadId);
    const r = await replaceFile(ctx, req.person!, id, up, "panel", req.ip);
    up.done();
    return r;
  });

  app.post("/api/videos/:id/choice", { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as any).id);
    const body = (req.body ?? {}) as any;
    visibleVideo(ctx, req.person!, id);
    if (typeof body.comment === "string") setComment(ctx, id, body.comment);
    const size = currentFile(ctx, id)?.size ?? 0;
    finishChoice(ctx, req.person!, id, choiceOf(ctx, body, size), req.ip);
    return videoView(ctx, req.person!, id);
  });

  // ---------- тексты публикации (тикет 28)
  const platformOf = (v: unknown) => {
    if (!PLATFORMS.includes(v as any)) throw new UserError("Такой Площадки нет");
    return v as (typeof PLATFORMS)[number];
  };
  app.post("/api/videos/:id/texts/retry", { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as any).id);
    retryTexts(ctx, req.person!, id, req.ip);
    return videoView(ctx, req.person!, id);
  });
  app.post("/api/videos/:id/texts/language", { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as any).id);
    changeLanguage(ctx, req.person!, id, str((req.body as any)?.language), req.ip);
    return videoView(ctx, req.person!, id);
  });
  app.post("/api/videos/:id/texts/:platform/rewrite", { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as any).id);
    rewritePlatform(ctx, req.person!, id, platformOf((req.params as any).platform), req.ip);
    return videoView(ctx, req.person!, id);
  });
  app.post("/api/videos/:id/texts/:platform", { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as any).id);
    editText(ctx, req.person!, id, platformOf((req.params as any).platform), req.body ?? {}, req.ip);
    return videoView(ctx, req.person!, id);
  });

  // ---------- Одобрение (тикет 29)
  app.get("/api/approval/queue", { preHandler: requireAuth }, async (req) => {
    if (req.person!.role !== "admin") throw new UserError("Только для Админа", "forbidden", 403);
    return approvalQueue(ctx);
  });
  const idOf = (req: any) => Number(req.params.id);
  app.post("/api/videos/:id/approval/proposal", { preHandler: requireAuth }, async (req) => {
    saveProposal(ctx, req.person!, idOf(req), req.body ?? {}, req.ip);
    return videoView(ctx, req.person!, idOf(req));
  });
  app.post("/api/videos/:id/approve", { preHandler: requireAuth }, async (req) => {
    await approve(ctx, req.person!, idOf(req), req.body ?? {}, req.ip);
    return videoView(ctx, req.person!, idOf(req));
  });
  app.post("/api/videos/:id/rework", { preHandler: requireAuth }, async (req) => {
    await sendToRework(ctx, req.person!, idOf(req), (req.body as any)?.comment, req.ip);
    return videoView(ctx, req.person!, idOf(req));
  });
  app.post("/api/videos/:id/reject", { preHandler: requireAuth }, async (req) => {
    await reject(ctx, req.person!, idOf(req), (req.body as any)?.comment, req.ip);
    return videoView(ctx, req.person!, idOf(req));
  });
  app.post("/api/videos/:id/withdraw", { preHandler: requireAuth }, async (req) => {
    withdraw(ctx, req.person!, idOf(req), req.ip);
    return videoView(ctx, req.person!, idOf(req));
  });
  app.post("/api/videos/:id/resubmit", { preHandler: requireAuth }, async (req) => {
    await resubmit(ctx, req.person!, idOf(req), req.ip);
    return videoView(ctx, req.person!, idOf(req));
  });
  app.post("/api/videos/:id/texts/by-file", { preHandler: requireAuth }, async (req) => {
    rewriteByFile(ctx, req.person!, idOf(req), req.ip);
    return videoView(ctx, req.person!, idOf(req));
  });

  app.post("/api/videos/:id/texts/keep", { preHandler: requireAuth }, async (req) => {
    keepTexts(ctx, req.person!, idOf(req), (req.body as any)?.fileVersion, req.ip);
    return videoView(ctx, req.person!, idOf(req));
  });

  app.post("/api/videos/:id/delete", { preHandler: requireAuth }, async (req) => {
    deleteDraft(ctx, req.person!, Number((req.params as any).id), req.ip);
    return { ok: true };
  });

  // ---------- превью: кадр версии (тикет 44), права — как у самого файла
  app.get("/api/videos/:id/thumb", { preHandler: requireAuth }, async (req, reply) => {
    const out = await thumbFor(ctx, req.person!, Number((req.params as any).id), Number((req.query as any).v) || undefined);
    // Адрес с ?v= меняется вместе с версией файла — картинку можно держать в кэше браузера.
    reply.header("content-type", "image/jpeg").header("cache-control", "private, max-age=604800");
    return reply.send(fs.createReadStream(out));
  });

  // ---------- просмотр файла в карточке (только тем, кто видит Видео)
  app.get("/api/videos/:id/file", { preHandler: requireAuth }, async (req, reply) => {
    const f = fileFor(ctx, req.person!, Number((req.params as any).id), Number((req.query as any).v) || undefined);
    const size = fs.statSync(f.path).size;
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
    let start = 0;
    let end = Math.min(size, CHUNK) - 1;
    if (m && (m[1] || m[2])) {
      if (m[1]) {
        start = Number(m[1]);
        end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      } else {
        start = Math.max(0, size - Number(m[2]));
        end = size - 1;
      }
      if (start >= size || start > end) return reply.code(416).header("content-range", `bytes */${size}`).send();
      end = Math.min(end, start + CHUNK - 1);
    }
    reply
      .code(206)
      .header("content-type", "video/mp4")
      .header("accept-ranges", "bytes")
      .header("content-range", `bytes ${start}-${end}/${size}`)
      .header("content-length", String(end - start + 1))
      .header("cache-control", "private, max-age=3600");
    return reply.send(fs.createReadStream(f.path, { start, end }));
  });
}
