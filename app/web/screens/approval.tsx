// Одобрение (тикет 29) по образцу prototypes/design/approval-dark.html: очередь сверху, шаги
// «Видео и время» → Площадки → «Решение»; слева превью и данные Видео.
import { useEffect, useState } from "react";
import { fmtDuration, fmtSize } from "../../src/domain/intake.ts";
import { PLATFORM_NAMES } from "../../src/domain/settings.ts";
import { LANG_SHORT, MAX_CHARS, composePost } from "../../src/domain/texts.ts";
import { PLATFORMS, type Platform } from "../../src/domain/types.ts";
import { icons } from "../icons.tsx";
import { ApiError, ErrorMsg, Link, Seg, api, fmtTime, Thumb, useApi, useToast, type ThumbInfo } from "../lib.tsx";
import { Header } from "./shell.tsx";
import { changedDraft, editDraft, fieldsOf, liveDrafts, type Draft, type Fields } from "../drafts.ts";
import { astanaIso } from "./upload.tsx";
import { DecisionsCard, type VideoFull } from "./videos.tsx";

type Queue = { items: { id: number; title: string; author: string; waitingSince: string; wait: string; platforms: Platform[]; thumb: ThumbInfo | null }[] };
type TimeKind = "now" | "next_slot" | "exact";

const svg = {
  back: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>,
  next: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>,
  redo: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 10-2.3 5.7M20 5v6h-6" /></svg>,
  x: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>,
  pen: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>,
  ok: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>,
};

/** ISO → «2026-12-24T18:00» для поля даты (время Астаны). */
function astanaLocal(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(new Date(iso).getTime() + 5 * 3600_000);
  return d.toISOString().slice(0, 16);
}

export function ApprovalScreen({ id, go, onChanged }: { id: number | null; go: (to: string) => void; onChanged: () => void }) {
  const queue = useApi<Queue>("/approval/queue");
  const items = queue.data?.items ?? [];
  const current = id ?? items[0]?.id ?? null;
  const oldest = items.reduce<string | null>((m, i) => (!m || i.waitingSince < m ? i.waitingSince : m), null);
  const [toast, show] = useToast();
  const sub = queue.data
    ? items.length === 0
      ? "Очередь пуста — новые Видео появятся здесь после текстов"
      : `${items.length} ${items.length === 1 ? "Видео ждёт" : "Видео ждут"} решения · старейшее — ${items.find((i) => i.waitingSince === oldest)?.wait.replace("ждёт ", "")}`
    : "";
  const decided = (msg: string) => {
    show(msg);
    onChanged();
    queue.reload();
    const next = items.find((i) => i.id !== current);
    go(next ? `/approval/${next.id}` : "/approval");
  };
  return (
    <main>
      <Header title="Одобрение" sub={sub} />
      <ErrorMsg error={queue.error} />
      {items.length > 0 && (
        <section className="card">
          <div className="lbl"><i className="o" />Очередь</div>
          <div className="ap-queue">
            {items.map((q) => (
              <a key={q.id} href={`/approval/${q.id}`} className={`ap-q ${q.id === current ? "on" : ""}`}
                onClick={(e) => { e.preventDefault(); go(`/approval/${q.id}`); }}>
                <Thumb id={q.id} thumb={q.thumb} />
                <div style={{ minWidth: 0 }}>
                  <b>{q.title}</b>
                  <span>{q.author}</span><br />
                  <span className="age">{q.wait}</span>
                </div>
              </a>
            ))}
          </div>
        </section>
      )}
      {current !== null && <Review key={current} id={current} go={go} onDecided={decided} />}
      {toast}
    </main>
  );
}

function Review({ id, go, onDecided }: { id: number; go: (to: string) => void; onDecided: (msg: string) => void }) {
  const { data: v, error, reload } = useApi<VideoFull>(`/videos/${id}`);
  const [step, setStep] = useState(0);
  const [plats, setPlats] = useState<Platform[] | null>(null);
  const [time, setTime] = useState<{ kind: TimeKind; at: string } | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<Platform, Draft>>>({});
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const working = v?.texts.working ?? false;
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(reload, 3000);
    return () => clearInterval(timer);
  }, [working, reload]);
  // Правка живёт, пока её текст не переписали: иначе старый текст сохранился бы поверх нового (тикет 51).
  useEffect(() => {
    if (!v) return;
    setPlats((p) => p ?? v.platforms);
    setTime((t) => t ?? { kind: (v.time.kind as TimeKind) ?? "next_slot", at: astanaLocal(v.time.at) });
    setDrafts((d) => liveDrafts(d, v.texts.items));
  }, [v]);

  if (!v) return <ErrorMsg error={error} />;
  if (!v.approval.can.decide) {
    return (
      <section className="card stack">
        <div className="lbl"><i />{v.title}</div>
        <div className="sub">Это Видео уже не ждёт Одобрения: <b style={{ color: "var(--txt)" }}>{v.statusLabel}</b>.</div>
        <div><Link to={`/videos/${v.id}`} go={go} className="btn">Открыть карточку</Link></div>
      </section>
    );
  }
  const chosen = plats ?? v.platforms;
  const t = time ?? { kind: "next_slot" as TimeKind, at: "" };
  const saved = v.platforms;
  const names = ["Видео и время", ...saved.map((p) => PLATFORM_NAMES[p]), "Решение"];
  const last = names.length - 1;
  const file = v.files[0];
  const textOf = (p: Platform) => v.texts.items.find((i) => i.platform === p);
  const choiceBody = () => ({ platforms: chosen, time: t.kind === "exact" ? { kind: "exact", at: astanaIso(t.at) } : { kind: t.kind } });
  const choiceChanged = () =>
    chosen.length !== saved.length || chosen.some((p) => !saved.includes(p)) || t.kind !== v.time.kind ||
    (t.kind === "exact" && Date.parse(astanaIso(t.at) ?? "") !== Date.parse(v.time.at ?? ""));

  /** Перед уходом с шага — сохранить, что поменяли. */
  const leave = async (): Promise<boolean> => {
    setErr(null);
    try {
      if (step === 0 && choiceChanged()) {
        setBusy(true);
        await api(`/videos/${v.id}/approval/proposal`, choiceBody());
        setPlats(null);
        reload();
      } else if (step > 0 && step < last) {
        const p = saved[step - 1]!;
        const changed = changedDraft(textOf(p), drafts[p]);
        if (changed) {
          setBusy(true);
          await api(`/videos/${v.id}/texts/${p}`, changed);
          reload();
        }
      }
      return true;
    } catch (e) {
      setErr((e as ApiError).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const goStep = async (n: number) => {
    if (n === step) return;
    // Площадки изменились — шаги пересчитаются, идём на первую Площадку.
    const target = step === 0 && choiceChanged() ? 1 : n;
    if (await leave()) setStep(Math.max(0, target));
  };
  // После правки Площадок шагов могло стать больше или меньше.
  const shown = Math.min(step, last);

  const decide = async (kind: "approve" | "rework" | "reject") => {
    setErr(null);
    if (kind === "rework" && !comment.trim()) return setErr("Напишите в комментарии, что поправить — Оператор увидит это в Telegram");
    setBusy(true);
    try {
      await api(`/videos/${v.id}/${kind}`, kind === "approve" ? { ...choiceBody(), fileVersion: file?.version } : { comment });
      onDecided(kind === "approve" ? `«${v.title}» одобрено` : kind === "rework" ? `«${v.title}» — на Доработку` : `«${v.title}» отклонено`);
    } catch (e) {
      setErr((e as ApiError).message);
      reload();
    } finally {
      setBusy(false);
    }
  };
  const rewrite = async (p: Platform) => {
    setErr(null);
    setBusy(true);
    try {
      await api(`/videos/${v.id}/texts/${p}/rewrite`, {});
      setDrafts(({ [p]: _, ...d }) => d);
      reload();
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  const byFile = async () => {
    setErr(null);
    setBusy(true);
    try {
      await api(`/videos/${v.id}/texts/by-file`, {});
      setDrafts({});
      reload();
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const nav = (ai?: Platform) => (
    <div className="ap-bar">
      {shown > 0 && <button className="btn gh" disabled={busy} onClick={() => goStep(shown - 1)}>{svg.back}Назад</button>}
      {ai && <button className="btn ai" disabled={busy || !!textOf(ai)?.working} onClick={() => rewrite(ai)}>{svg.redo}Переписать ИИ</button>}
      <span className="sp" />
      <span className="cnt num">{shown + 1} / {names.length}</span>
      <button className="btn p" disabled={busy} onClick={() => goStep(shown + 1)}>Дальше{svg.next}</button>
    </div>
  );

  const stale = v.approval.staleTexts;
  const staleNote = v.approval.newFile && (
    <div className="ap-file">
      <span>Файл заменён (версия {file?.version}), тексты написаны по прежнему{stale.length < saved.length ? `: ${stale.map((p) => PLATFORM_NAMES[p]).join(", ")}` : ""}.
        {shown === last && " «Одобрить» выпустит их как есть."}</span>
      <button className="btn sm ai" disabled={busy || working} onClick={byFile}>{svg.redo}Переписать тексты по новому файлу</button>
    </div>
  );

  let pane;
  if (shown === 0) {
    const toggle = (p: Platform) => setPlats(chosen.includes(p) ? chosen.filter((x) => x !== p) : [...chosen, p]);
    pane = (
      <>
        <div className="lbl"><i />Шаг 1 · Видео и время</div>
        <h2 className="ap-h2">{v.title}</h2>
        <div className="note"><small>Комментарий {v.authorRole === "admin" ? "Админа" : "Оператора"}</small>{v.comment || <span className="dim">без комментария</span>}</div>
        {v.approval.reworkComment && <div className="note rw"><small>Было на Доработке</small>{v.approval.reworkComment}</div>}
        {staleNote}
        <div className="field ap-field">
          <label>Площадки <em>предложение {v.author} — можно изменить</em></label>
          <div className="ap-plats">
            {PLATFORMS.map((p) => {
              const enabled = v.enabledPlatforms.includes(p);
              const on = chosen.includes(p);
              return (
                <button key={p} type="button" className={`ap-pl ${on ? "on" : ""}`} disabled={!enabled} aria-pressed={on}
                  title={enabled ? undefined : "Выключена в Настройках"} onClick={() => toggle(p)}>
                  <span className="cb" /><span className="nm">{PLATFORM_NAMES[p]}</span>
                  <small className="num">{on ? (saved.includes(p) && !choiceChanged() ? v.approval.exits[p] ?? "" : "") : enabled ? "" : "выкл."}</small>
                </button>
              );
            })}
          </div>
        </div>
        <div className="field ap-field">
          <label>Когда выпускать</label>
          <Seg<TimeKind> value={t.kind} onChange={(k) => setTime({ ...t, kind: k })}
            options={[["now", "Сейчас"], ["next_slot", "Ближайший Слот"], ["exact", t.kind === "exact" && t.at ? t.at.slice(8, 10) + "." + t.at.slice(5, 7) + " · " + t.at.slice(11) : "Дата"]]} />
          {t.kind === "exact" && (
            <div className="unit">
              <input type="datetime-local" aria-label="Дата и время выхода" value={t.at} onChange={(e) => setTime({ ...t, at: e.target.value })} />
              время Астаны
            </div>
          )}
          <div className="ap-hint">{t.kind === "now" ? "«Сейчас» — сразу после Одобрения." : "Слот занимается в момент Одобрения; время, которое к Одобрению прошло, — сразу."}</div>
        </div>
        {choiceChanged() && <div className="ap-hint">Изменения сохранятся по «Дальше»; новым Площадкам ИИ напишет тексты.</div>}
        <ErrorMsg error={err} />
        {nav()}
      </>
    );
  } else if (shown < last) {
    const p = saved[shown - 1]!;
    const i = textOf(p);
    const d: Fields = drafts[p] ?? (i ? fieldsOf(i) : { title: "", body: "", signature: "", hashtags: "" });
    const set = (patch: Partial<Fields>) => i && setDrafts((all) => ({ ...all, [p]: editDraft(i, all[p], patch) }));
    const tags = d.hashtags.split(/[\s,;]+/).filter(Boolean).map((w) => (w.startsWith("#") ? w : `#${w}`));
    const len = composePost({ body: d.body.trim(), signature: d.signature.trim(), hashtags: tags }).length;
    const max = MAX_CHARS[p];
    const busyText = !i?.body || i.working;
    pane = (
      <>
        <div className="lbl"><i />Шаг {shown + 1} · {PLATFORM_NAMES[p]}</div>
        <h2 className="ap-h2">Тексты для {PLATFORM_NAMES[p]} <span className="dim ap-lang">{i?.languageLabel ?? ""}</span></h2>
        {busyText ? (
          <div className="card working ap-working"><span className="spin" aria-hidden /><div><b>ИИ пишет текст</b><div className="sub">Обычно меньше минуты — шаг обновится сам.</div></div></div>
        ) : (
          <>
            {p === "youtube" && (
              <div className="field ap-field">
                <label>Заголовок <em className="num">{d.title.length} / 100</em></label>
                <input type="text" aria-label="Заголовок" maxLength={100} value={d.title} onChange={(e) => set({ title: e.target.value })} />
              </div>
            )}
            <div className="field ap-field">
              <label>{p === "youtube" ? "Описание" : "Текст поста"} <em className={`num ${len > max ? "bad" : ""}`}>{len} / {max} знаков</em></label>
              <textarea rows={5} aria-label={p === "youtube" ? "Описание" : "Текст поста"} value={d.body} onChange={(e) => set({ body: e.target.value })} />
            </div>
            <div className="field ap-field">
              <label>Хештеги</label>
              <input type="text" aria-label="Хештеги" value={d.hashtags} placeholder="#чиптюнинг #автосервис" onChange={(e) => set({ hashtags: e.target.value })} />
            </div>
            <div className="field ap-field">
              <label>Подпись</label>
              <input type="text" aria-label="Подпись" value={d.signature} onChange={(e) => set({ signature: e.target.value })} />
            </div>
            <div className="fixed">Постоянные хештеги и подпись из Настроек Площадки уже стоят — их тоже можно поправить.</div>
          </>
        )}
        {i?.error && <div className="errbox" style={{ marginTop: 16 }}><small>Не удалось переписать</small>{i.error}</div>}
        <ErrorMsg error={err} />
        {nav(p)}
      </>
    );
  } else {
    pane = (
      <>
        <div className="lbl"><i />Шаг {shown + 1} · Решение</div>
        <h2 className="ap-h2">Проверено Площадок: {saved.length} из 6</h2>
        {staleNote}
        <div className="ap-sum">
          {PLATFORMS.map((p) => (
            <div key={p} className={saved.includes(p) ? "" : "x"}>
              <b>{PLATFORM_NAMES[p]}</b>
              <span className="num">{saved.includes(p) ? `выход ${v.approval.exits[p] ?? "—"}` : "не выбрана"}</span>
            </div>
          ))}
        </div>
        <div className="field ap-field">
          <label>Комментарий <em>для Доработки — обязательно, причина отказа — необязательно</em></label>
          <textarea rows={3} aria-label="Комментарий" maxLength={2000} value={comment} placeholder="Перезапиши звук в начале — гудит компрессор" onChange={(e) => setComment(e.target.value)} />
        </div>
        <ErrorMsg error={err} />
        <div className="ap-bar">
          <button className="btn gh" disabled={busy} onClick={() => goStep(shown - 1)}>{svg.back}Назад</button>
          <span className="sp" />
          <button className="btn r" disabled={busy} onClick={() => decide("reject")}>{svg.x}Отклонить</button>
          <button className="btn w" disabled={busy} onClick={() => decide("rework")}>{svg.pen}На Доработку</button>
          <button className="btn p" disabled={busy || working} onClick={() => decide("approve")}>{svg.ok}Одобрить</button>
        </div>
      </>
    );
  }

  return (
    <>
      <section className="card">
        <div className="ap-steps">
          {names.map((n, i) => (
            <button key={n} type="button" aria-current={i === shown ? "step" : undefined} title={n} aria-label={`Шаг ${i + 1}: ${n}${i < shown ? ", пройден" : ""}`} className={`ap-st ${i < shown ? "done" : ""} ${i === shown ? "on" : ""}`} disabled={busy} onClick={() => goStep(i)}>
              <span className="n num">{i < shown ? icons.check : i + 1}</span><span className="t">{n}</span>
            </button>
          ))}
        </div>
        <div className="ap-work">
          <div className="ap-side">
            <div className="video">
              {file ? <video controls playsInline preload="metadata" poster={`/api/videos/${v.id}/thumb?v=${file.version}`} src={`/api/videos/${v.id}/file?v=${file.version}`} /> : null}
              {file?.durationSec ? <span className="dur num">{fmtDuration(file.durationSec)}</span> : null}
            </div>
            <div className="ap-meta">
              <div><span>Автор</span>{v.author}</div>
              <div><span>Получено</span><span className="num" style={{ color: "var(--txt)" }}>{fmtTime(v.createdAt)}</span></div>
              <div><span>Файл</span>версия {file?.version ?? "—"} · {file ? fmtSize(file.size) : "—"}</div>
              <div><span>Язык</span>{v.language ? LANG_SHORT[v.language as "ru"] : "как в Настройках"}</div>
              <div><span>Карточка</span><Link to={`/videos/${v.id}`} go={go}>открыть</Link></div>
            </div>
          </div>
          <div className="ap-pane">{pane}</div>
        </div>
      </section>
      {v.approval.decisions.length > 0 && <DecisionsCard items={v.approval.decisions} />}
    </>
  );
}
