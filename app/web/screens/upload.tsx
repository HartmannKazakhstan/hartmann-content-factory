// Загрузка Видео из панели (тикеты 11, 20, 27): tus-js-client с докачкой, прогресс в % и «осталось ~N мин»,
// подсказка не блокировать экран и Screen Wake Lock; комментарий, Площадки и время — как в боте.
import { useEffect, useRef, useState } from "react";
import * as tus from "tus-js-client";
import { MB, fmtSize, tooBigFor } from "../../src/domain/intake.ts";
import { PLATFORM_NAMES } from "../../src/domain/settings.ts";
import { PLATFORMS, type Platform } from "../../src/domain/types.ts";
import { icons } from "../icons.tsx";
import { ApiError, ErrorMsg, Link, Seg, api, fmtTime, useApi } from "../lib.tsx";
import { Header } from "./shell.tsx";

// ---------- выбор Площадок и времени (общий для загрузки и Черновика)

export type ChoiceState = { comment: string; platforms: Platform[]; timeKind: "next_slot" | "now" | "exact"; at: string };

export function emptyChoice(enabled: Platform[], size: number): ChoiceState {
  return { comment: "", platforms: PLATFORMS.filter((p) => enabled.includes(p) && !tooBigFor(p, size)), timeKind: "next_slot", at: "" };
}

/** «2026-12-24T18:00» из поля даты — это время Астаны (UTC+5), а не часового пояса браузера. */
export function astanaIso(local: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  return new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!) - 5 * 3600_000).toISOString();
}

export function choiceBody(c: ChoiceState) {
  return {
    comment: c.comment,
    platforms: c.platforms,
    time: c.timeKind === "exact" ? { kind: "exact", at: astanaIso(c.at) } : { kind: c.timeKind },
  };
}

export function ChoiceForm({ value: c, onChange, enabled, size, maxMb, noComment }: {
  value: ChoiceState;
  onChange: (c: ChoiceState) => void;
  enabled: Platform[];
  size: number;
  maxMb: Partial<Record<Platform, number>>;
  noComment?: boolean;
}) {
  const big = enabled.filter((p) => size > 0 && tooBigFor(p, size));
  const toggle = (p: Platform) => onChange({ ...c, platforms: c.platforms.includes(p) ? c.platforms.filter((x) => x !== p) : [...c.platforms, p] });
  return (
    <>
      {!noComment && (
        <div className="field">
          <label>Комментарий для ИИ <em>что на видео, что упомянуть</em></label>
          <textarea rows={3} maxLength={2000} value={c.comment} placeholder="Например: показываю сканер Launch X431 на Камри, ошибка P0300, нашли форсунку."
            onChange={(e) => onChange({ ...c, comment: e.target.value })} />
        </div>
      )}
      <div className="field">
        <label>Площадки <em>{c.platforms.length} из {enabled.length}</em></label>
        <div className="pchips">
          {PLATFORMS.filter((p) => enabled.includes(p)).map((p) => (
            <button key={p} type="button" disabled={big.includes(p)} className={`pchip ${c.platforms.includes(p) && !big.includes(p) ? "on" : "off"}`}
              aria-pressed={c.platforms.includes(p)} onClick={() => toggle(p)}>
              {PLATFORM_NAMES[p]}
            </button>
          ))}
        </div>
        {big.map((p) => (
          <div key={p} className="warnline">{icons.warn} {PLATFORM_NAMES[p]} принимает файлы до {fmtSize((maxMb[p] ?? 0) * MB)} — Площадка снята.</div>
        ))}
        {enabled.length < PLATFORMS.length && <div className="sub" style={{ marginTop: 0 }}>Выключенные в Настройках Площадки не показаны.</div>}
      </div>
      <div className="field">
        <label>Когда</label>
        <Seg<ChoiceState["timeKind"]> value={c.timeKind} onChange={(k) => onChange({ ...c, timeKind: k })}
          options={[["next_slot", "Ближайший Слот"], ["now", "Сейчас"], ["exact", "Выбрать"]]} />
        {c.timeKind === "exact" && (
          <div className="unit">
            <input type="datetime-local" aria-label="Дата и время выхода" value={c.at} onChange={(e) => onChange({ ...c, at: e.target.value })} />
            время Астаны
          </div>
        )}
      </div>
    </>
  );
}

// ---------- экран загрузки

type Intake = {
  maxUploadMb: number;
  platforms: { id: Platform; name: string; maxMb: number | null }[];
  open: { id: string; name: string; size: number; sizeLabel: string; offset: number; createdAt: string; finished: boolean }[];
};
type Phase = "idle" | "uploading" | "retrying" | "paused" | "checking" | "done" | "failed";

const PHASE_TEXT: Record<Phase, string> = {
  idle: "",
  uploading: "Загружается",
  retrying: "Связь пропала — пробуем снова",
  paused: "Связь пропала. Загрузка продолжится сама, когда сеть вернётся",
  checking: "Проверяем файл",
  done: "Файл загружен и проверен",
  failed: "Не загрузилось",
};

function errText(e: unknown): string {
  const r = (e as { originalResponse?: { getBody(): string; getStatus(): number } | null }).originalResponse;
  const body = r?.getBody?.();
  if (body && !body.startsWith("<")) return body;
  if (r?.getStatus?.() === 401) return "Вход в панель закончился — войдите заново и выберите тот же файл";
  return "Сервер не ответил. Проверьте связь и нажмите «Продолжить».";
}

export function Upload({ go, replaceId }: { go: (to: string) => void; replaceId?: number }) {
  const { data, error, reload } = useApi<Intake>("/videos/intake");
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [sent, setSent] = useState(0);
  const [eta, setEta] = useState<number | null>(null);
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [choice, setChoice] = useState<ChoiceState | null>(null);
  const [pending, setPending] = useState(false);
  const [resumed, setResumed] = useState<number | null>(null);
  // «К Заметке?» (тикет 46): события сегодня и в ближайшие 14 дней.
  const notes = useApi<{ items: { id: number; label: string }[] }>(replaceId ? null : "/notes/upcoming");
  const [noteId, setNoteId] = useState(0);
  const up = useRef<tus.Upload | null>(null);
  const wake = useRef<{ release(): Promise<void> } | null>(null);
  const speed = useRef<{ t: number; b: number; rate: number }>({ t: 0, b: 0, rate: 0 });
  const enabled = (data?.platforms ?? []).map((p) => p.id);
  const maxMb = Object.fromEntries((data?.platforms ?? []).filter((p) => p.maxMb).map((p) => [p.id, p.maxMb!]));

  // Экран не гаснет, пока идёт загрузка (на телефоне — иначе браузер может её усыпить).
  const lock = async () => {
    try {
      wake.current = await (navigator as any).wakeLock?.request("screen");
    } catch {
      /* не поддерживается — остаётся подсказка */
    }
  };
  const unlock = () => {
    wake.current?.release().catch(() => {});
    wake.current = null;
  };
  const active = phase === "uploading" || phase === "retrying" || phase === "checking" || phase === "paused";
  useEffect(() => {
    if (!active) return;
    const onVis = () => document.visibilityState === "visible" && !wake.current && lock();
    const onOnline = () => {
      if (up.current && phase === "paused") {
        setPhase("uploading");
        up.current.start();
      }
    };
    const beforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    document.addEventListener("visibilitychange", onVis);
    addEventListener("online", onOnline);
    addEventListener("beforeunload", beforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      removeEventListener("online", onOnline);
      removeEventListener("beforeunload", beforeUnload);
    };
  }, [active, phase]);
  useEffect(() => () => {
    up.current?.abort();
    unlock();
  }, []);

  const pick = (f: File | null) => {
    setErr(null);
    if (!f || !data) return;
    if (f.size > data.maxUploadMb * MB) {
      setErr(`Файл ${fmtSize(f.size)} — больше лимита ${data.maxUploadMb} МБ.`);
      return;
    }
    setFile(f);
    setChoice((c) => {
      const base = emptyChoice(enabled, f.size);
      return c ? { ...c, platforms: c.platforms.filter((p) => !tooBigFor(p, f.size)) } : base;
    });
    start(f);
  };

  const start = (f: File) => {
    setPhase("uploading");
    setSent(0);
    setEta(null);
    speed.current = { t: Date.now(), b: 0, rate: 0 };
    void lock();
    const u = new tus.Upload(f, {
      endpoint: "/api/uploads",
      // Обрыв связи: повторы почти 10 минут, дальше «Продолжить» или сама, когда сеть вернётся.
      retryDelays: [0, 1000, 3000, 5000, 10_000, 20_000, 30_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000],
      metadata: { filename: f.name, filetype: f.type || "video/mp4" },
      storeFingerprintForResuming: true,
      removeFingerprintOnSuccess: true,
      onProgress(bytes, total) {
        setSent(bytes);
        setPhase(bytes >= total ? "checking" : "uploading");
        const now = Date.now();
        const s = speed.current;
        if (now - s.t >= 2000) {
          const rate = (bytes - s.b) / ((now - s.t) / 1000);
          s.rate = s.rate ? s.rate * 0.6 + rate * 0.4 : rate;
          s.t = now;
          s.b = bytes;
          setEta(s.rate > 0 ? (total - bytes) / s.rate : null);
        }
      },
      onShouldRetry(e) {
        const status = (e as any).originalResponse?.getStatus?.() ?? 0;
        if (status >= 400 && status < 500 && status !== 409 && status !== 423) return false;
        setPhase("retrying");
        return true;
      },
      onError(e) {
        const status = (e as any).originalResponse?.getStatus?.() ?? 0;
        if (status >= 400 && status < 500) {
          setPhase("failed");
          setErr(errText(e));
          unlock();
          reload();
        } else {
          setPhase("paused");
        }
      },
      onSuccess() {
        setUploadId(u.url?.split("/").pop() ?? null);
        setPhase("done");
        unlock();
      },
    });
    up.current = u;
    u.findPreviousUploads().then((prev) => {
      if (prev.length) {
        u.resumeFromPreviousUpload(prev[0]!);
        const o = data?.open.find((x) => prev[0]!.uploadUrl?.endsWith(x.id));
        if (o) setResumed(Math.floor((o.offset / o.size) * 100));
      }
      u.start();
    });
  };

  const resume = () => {
    if (!up.current) return;
    setErr(null);
    setPhase("uploading");
    void lock();
    up.current.start();
  };

  // Отправить: если файл ещё грузится — отправим сами, как только докачается.
  const submit = async () => {
    setErr(null);
    if (!replaceId && choice) {
      if (choice.platforms.length === 0) return setErr("Отметьте хотя бы одну Площадку");
      if (choice.timeKind === "exact" && !astanaIso(choice.at)) return setErr("Укажите дату и время выхода");
    }
    if (phase !== "done" || !uploadId) return setPending(true);
    try {
      if (replaceId) {
        await api(`/videos/${replaceId}/replace`, { uploadId });
        go(`/videos/${replaceId}`);
      } else {
        const r = await api<{ id: number }>("/videos", { uploadId, ...choiceBody(choice!), noteId: noteId || undefined });
        go(`/videos/${r.id}`);
      }
    } catch (e) {
      setPending(false);
      setErr((e as ApiError).message);
    }
  };
  useEffect(() => {
    if (pending && phase === "done" && uploadId) void submit();
    if (pending && phase === "failed") setPending(false);
  }, [pending, phase, uploadId]);

  const drop = async (id: string) => {
    await api("/videos/uploads/drop", { id });
    reload();
  };

  const pct = file ? Math.min(100, Math.floor((sent / file.size) * 100)) : 0;
  const left = eta !== null && phase === "uploading" ? (eta < 60 ? "меньше минуты" : `~${Math.ceil(eta / 60)} мин`) : null;
  const leftovers = (data?.open ?? []).filter((o) => !uploadId || o.id !== uploadId);

  return (
    <main className="upload">
      <Link to={replaceId ? `/videos/${replaceId}` : "/"} go={go} className="crumb"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>{replaceId ? "Карточка Видео" : "Все Видео"}</Link>
      <Header title={replaceId ? "Заменить файл" : "Новое Видео"}
        sub={replaceId ? "Новый файл станет текущей версией, прежний останется в истории." : `Файл до ${data?.maxUploadMb ?? 2000} МБ, MP4 или MOV — как есть, без обработки. Дальше всё как у Видео из бота.`} />
      <ErrorMsg error={error} />

      <section className="card stack">
        {!file ? (
          <label className="drop">
            <input type="file" accept="video/*,.mov,.mp4,.m4v" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
            <span>{icons.plus}</span>
            <b>Выберите файл Видео</b>
            <span className="dim">или перетащите его сюда</span>
          </label>
        ) : (
          <div>
            <div className="upl">
              <LocalThumb file={file} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <b className="fname">{file.name}</b>
                <div className="num dim small">
                  {fmtSize(sent)} из {fmtSize(file.size)}{left ? ` · осталось ${left}` : ""}
                </div>
              </div>
              <b className="num pct">{pct}%</b>
            </div>
            <div className="prog"><span style={{ width: `${pct}%` }} className={phase === "retrying" || phase === "paused" ? "wt" : ""} /></div>
            <div className="upl-state">
              <span className={`st ${phase === "done" ? "ok" : phase === "failed" ? "er" : phase === "uploading" || phase === "checking" ? "go" : "wt"}`}>{PHASE_TEXT[phase]}{phase === "checking" ? "…" : ""}</span>
              {resumed !== null && phase !== "done" && <span className="dim small">продолжаем с {resumed}%</span>}
              <span className="sp" />
              {phase === "paused" && <button className="btn sm" onClick={resume}>Продолжить</button>}
              {phase === "failed" && <button className="btn sm" onClick={() => { setFile(null); setPhase("idle"); setErr(null); }}>Выбрать другой файл</button>}
            </div>
          </div>
        )}
        {(file && phase !== "done" && phase !== "failed") || !file ? (
          <div className="hint">{icons.warn}Не блокируйте экран и не закрывайте вкладку, пока идёт загрузка. Если связь пропадёт — продолжим с того же места; после перезагрузки страницы выберите тот же файл.</div>
        ) : null}
        <ErrorMsg error={err} />
      </section>

      {leftovers.length > 0 && !file && (
        <section className="card">
          <div className="lbl"><i className="o" />Недокачанные загрузки</div>
          {leftovers.map((o) => (
            <div className="person" key={o.id}>
              <div className="who" style={{ flexBasis: 240 }}>
                <div>
                  <b style={{ wordBreak: "break-all" }}>{o.name}</b>
                  <div className="sub" style={{ marginTop: 2 }}>
                    {o.finished ? "докачан, но не отправлен" : `${fmtSize(o.offset)} из ${o.sizeLabel} · ${Math.floor((o.offset / o.size) * 100)}%`} · начат {fmtTime(o.createdAt)}
                    {!o.finished && " · выберите тот же файл — продолжим с этого места"}
                  </div>
                </div>
              </div>
              <div className="acts"><button className="btn sm r" onClick={() => drop(o.id)}>Удалить</button></div>
            </div>
          ))}
          <div className="sub" style={{ marginTop: 8 }}>Недокачанное удаляется само через 24 часа.</div>
        </section>
      )}

      {!replaceId && data && (
        <section className="card stack">
          {!!notes.data?.items.length && (
            <div className="field">
              <label htmlFor="up-note">К Заметке? <em>события на 14 дней · условия из Заметки попадут в тексты</em></label>
              <select id="up-note" value={noteId} onChange={(e) => setNoteId(Number(e.target.value))}>
                <option value={0}>Без Заметки</option>
                {notes.data.items.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
              </select>
            </div>
          )}
          <ChoiceForm value={choice ?? emptyChoice(enabled, file?.size ?? 0)} onChange={setChoice} enabled={enabled} size={file?.size ?? 0} maxMb={maxMb} />
        </section>
      )}

      <div className="dock">
        {pending && phase !== "done" && <span className="dim small">Отправим, как только файл докачается</span>}
        <button className="btn p" disabled={!file || phase === "failed" || pending} onClick={() => void submit()}>
          {replaceId ? "Заменить файл" : "Отправить"}
        </button>
      </div>
    </main>
  );
}

/** Кадр выбранного файла прямо в браузере (тикет 44); если браузер не умеет этот кодек (HEVC) — серая заглушка. */
function LocalThumb({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    setReady(false);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return (
    <span className={`th${ready ? " has" : ""}`}>
      {url && <video className="thf" src={`${url}#t=0.5`} muted playsInline preload="metadata" onLoadedData={() => setReady(true)}
        style={ready ? undefined : { visibility: "hidden" }} />}
    </span>
  );
}
