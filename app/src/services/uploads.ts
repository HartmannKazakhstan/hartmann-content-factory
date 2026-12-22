// Загрузка Видео из панели по протоколу tus с докачкой (тикет 20): файл пишется потоком на диск,
// вход проверяется на каждом запросе, продолжить или удалить загрузку может только её владелец,
// после загрузки — проверка ffprobe, недокачанное удаляется через 24 часа.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Server } from "@tus/server";
import { FileStore } from "@tus/file-store";
import { MB, UPLOAD_TTL_MS, fmtSize, uploadProblem, type ProbeInfo } from "../domain/intake.ts";
import { parseCookies, SESSION_COOKIE } from "../routes/http.ts";
import { iso, type Ctx } from "./context.ts";
import { UserError, resolveSession, type PersonRow } from "./people.ts";
import { getSection } from "./settings.ts";
import type { NewFile } from "./videos.ts";

export const UPLOADS_PATH = "/api/uploads";

type UploadRow = { id: string; person_id: number; file_name: string; size: number; created_at: string; finished_at: string | null; probe: string | null };

const reject = (status_code: number, body: string) => ({ status_code, body });

function personOf(ctx: Ctx, headers: { get(name: string): string | null }): PersonRow | null {
  const token = parseCookies(headers.get("cookie") ?? undefined)[SESSION_COOKIE];
  if (!token) return null;
  return resolveSession(ctx, token)?.person ?? null;
}

const row = (ctx: Ctx, id: string) => ctx.db.prepare("SELECT * FROM uploads WHERE id = ?").get(id) as UploadRow | undefined;

function removeFiles(ctx: Ctx, id: string) {
  if (!/^[a-f0-9]{32}$/.test(id)) return;
  for (const f of [id, `${id}.json`]) fs.rmSync(path.join(ctx.config.uploadsDir, f), { force: true });
}

export function createTusServer(ctx: Ctx): Server {
  fs.mkdirSync(ctx.config.uploadsDir, { recursive: true, mode: 0o700 });
  return new Server({
    path: UPLOADS_PATH,
    datastore: new FileStore({ directory: ctx.config.uploadsDir }),
    relativeLocation: true,
    respectForwardedHeaders: true,
    maxSize: () => getSection(ctx, "storage").maxUploadMb * MB,
    // Имя файла на диске — случайное (тикет 20).
    namingFunction: () => crypto.randomBytes(16).toString("hex"),
    async onIncomingRequest(req, uploadId) {
      const p = personOf(ctx, req.headers);
      if (!p) throw reject(401, "Войдите в панель заново");
      if (req.method !== "POST" && req.method !== "OPTIONS") {
        const r = row(ctx, uploadId);
        if (!r || r.person_id !== p.id) throw reject(404, "Загрузка не найдена");
      }
    },
    async onUploadCreate(req, upload) {
      const p = personOf(ctx, req.headers)!;
      const open = (ctx.db.prepare("SELECT COUNT(*) AS n FROM uploads WHERE person_id = ? AND finished_at IS NULL").get(p.id) as { n: number }).n;
      const size = upload.size ?? NaN;
      const problem = uploadProblem({ size, maxMb: getSection(ctx, "storage").maxUploadMb, freeBytes: ctx.freeDisk(), openUploads: open });
      if (problem) throw reject(413, problem); // 4xx (кроме 409/423) tus-js-client не повторяет
      const name = String(upload.metadata?.filename ?? "video.mp4").replace(/[\\/\0]/g, "_").slice(0, 200) || "video.mp4";
      ctx.db.prepare("INSERT INTO uploads (id, person_id, file_name, size, created_at) VALUES (?, ?, ?, ?, ?)").run(upload.id, p.id, name, size, iso(ctx.now()));
      return {};
    },
    async onUploadFinish(_req, upload) {
      const file = path.join(ctx.config.uploadsDir, upload.id);
      const probe = await ctx.probe(file);
      if (!probe.ok) {
        ctx.db.prepare("DELETE FROM uploads WHERE id = ?").run(upload.id);
        removeFiles(ctx, upload.id);
        throw reject(422, `Файл не принят: ${probe.reason}. Нужно видео MP4 или MOV.`);
      }
      ctx.db.prepare("UPDATE uploads SET finished_at = ?, probe = ? WHERE id = ?").run(iso(ctx.now()), JSON.stringify(probe.info), upload.id);
      return {};
    },
  }).on("POST_TERMINATE", (_req: unknown, _res: unknown, id: string) => {
    ctx.db.prepare("DELETE FROM uploads WHERE id = ?").run(id);
  });
}

/** Докачанный и проверенный файл человека — для нового Видео или замены. Запись загрузки после этого не нужна. */
export function takeUpload(ctx: Ctx, person: PersonRow, uploadId: unknown): NewFile & { done: () => void } {
  const id = typeof uploadId === "string" ? uploadId : "";
  const r = row(ctx, id);
  if (!r || r.person_id !== person.id) throw new UserError("Загрузка не найдена — выберите файл ещё раз");
  if (!r.finished_at || !r.probe) throw new UserError("Файл ещё загружается");
  const file = path.join(ctx.config.uploadsDir, r.id);
  if (!fs.existsSync(file)) throw new UserError("Файл загрузки не найден — загрузите его ещё раз");
  return {
    path: file,
    name: r.file_name,
    size: fs.statSync(file).size,
    probe: JSON.parse(r.probe) as ProbeInfo,
    done: () => {
      ctx.db.prepare("DELETE FROM uploads WHERE id = ?").run(r.id);
      removeFiles(ctx, r.id);
    },
  };
}

/** Незавершённые загрузки человека — чтобы панель предложила продолжить. */
export function openUploads(ctx: Ctx, person: PersonRow) {
  return (ctx.db.prepare("SELECT id, file_name, size, created_at, finished_at FROM uploads WHERE person_id = ? ORDER BY created_at DESC")
    .all(person.id) as UploadRow[]).map((r) => {
    let offset = 0;
    try {
      offset = fs.statSync(path.join(ctx.config.uploadsDir, r.id)).size;
    } catch {
      /* файла уже нет */
    }
    return { id: r.id, name: r.file_name, size: r.size, sizeLabel: fmtSize(r.size), offset, createdAt: r.created_at, finished: !!r.finished_at };
  });
}

/** Удалить свою незавершённую загрузку (кнопка в панели). */
export function dropUpload(ctx: Ctx, person: PersonRow, id: string) {
  const r = row(ctx, id);
  if (!r || r.person_id !== person.id) throw new UserError("Загрузка не найдена", "not_found", 404);
  ctx.db.prepare("DELETE FROM uploads WHERE id = ?").run(id);
  removeFiles(ctx, id);
}

/**
 * Через 24 часа удаляются недокачанные и неиспользованные загрузки, а также файлы без записи
 * (например, временные файлы бота). Вызывает служба «веб» раз в час.
 */
export function cleanupUploads(ctx: Ctx): number {
  const edge = ctx.now().getTime() - UPLOAD_TTL_MS;
  const old = ctx.db.prepare("SELECT id FROM uploads WHERE created_at < ?").all(iso(new Date(edge))) as { id: string }[];
  for (const r of old) {
    ctx.db.prepare("DELETE FROM uploads WHERE id = ?").run(r.id);
    removeFiles(ctx, r.id);
  }
  let orphans = 0;
  const known = new Set((ctx.db.prepare("SELECT id FROM uploads").all() as { id: string }[]).map((r) => r.id));
  let names: string[] = [];
  try {
    names = fs.readdirSync(ctx.config.uploadsDir);
  } catch {
    return old.length;
  }
  for (const n of names) {
    const id = n.replace(/\.json$/, "");
    if (known.has(id)) continue;
    const f = path.join(ctx.config.uploadsDir, n);
    try {
      if (fs.statSync(f).mtimeMs < edge) {
        fs.rmSync(f, { force: true });
        orphans++;
      }
    } catch {
      /* пропускаем */
    }
  }
  return old.length + orphans;
}
