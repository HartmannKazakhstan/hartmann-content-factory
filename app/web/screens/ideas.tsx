// Идеи → Заметки (тикет 46) по образцу prototypes/design/notes-dark.html. «Наши хиты» — hits.tsx, «Подборки» и «Все идеи» — digests.tsx.
import { useEffect, useRef, useState } from "react";
import { digestPath } from "../../src/domain/digest-ideas.ts";
import { icons } from "../icons.tsx";
import { ApiError, ErrorMsg, Link, Loading, Thumb, api, useApi, useToast, type Person, type ThumbInfo } from "../lib.tsx";

type Card = {
  id: number;
  text: string;
  day: string;
  dayNum: string;
  month: string;
  weekday: string;
  dayLabel: string;
  until: string;
  daysUntil: number;
  status: "ahead" | "past";
  language: "ru" | "kz";
  remindDays: number;
  authorId: number;
  author: string;
  scenarios: number;
  writing: boolean;
  videos: number;
  voice: boolean;
};
type ListItem = Card & { group: string; keepUntil: string | null };
export type Scenario = {
  id: number;
  title: string;
  hook: string;
  shots: string[];
  voiceover: string;
  durationSec: number;
  platformNames: string[];
  status: "new" | "work" | "done" | "rejected";
  model: string;
  basedOn?: { id: number; url: string; title: string }[];
  copy: string;
};
type View = Card & {
  remindOn: string;
  remindPassed: boolean;
  stale: boolean;
  lastError: string | null;
  model: string;
  scenarioList: Scenario[];
  videoList: { id: number; title: string; statusLabel: string; author: string; thumb: ThumbInfo | null; open: boolean }[];
  can: { edit: boolean };
};
type Parsed = { day: string | null; text: string; language: "ru" | "kz"; heard?: string };

const STATUS: [Scenario["status"], string][] = [["new", "Новая"], ["work", "В работе"], ["done", "Снято"], ["rejected", "Не подходит"]];
const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const WEEK = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const tone = (c: { daysUntil: number; status: string }) => (c.status === "past" ? "" : c.daysUntil === 0 ? "today" : c.daysUntil <= 7 ? "soon" : "");
const untilTone = (c: { daysUntil: number; status: string }) => (c.status === "past" ? "d" : c.daysUntil === 0 ? "l" : c.daysUntil <= 7 ? "" : "d");
export const errText = (e: unknown) => (e instanceof ApiError ? e.message : "Сервер не отвечает");

function dayWords(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} · ${WEEK[d.getUTCDay()]}`;
}

const Mic = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
);

type IdeasTab = "notes" | "digests" | "hits" | "all";

/** Вкладки «Идей»: Оператор видит только «Заметки». */
export function IdeasTabs({ on, admin, go }: { on: IdeasTab; admin: boolean; go: (to: string) => void }) {
  const tab = (id: IdeasTab, label: string, to: string) => (
    <button type="button" role="tab" aria-selected={on === id} className={on === id ? "on" : ""} onClick={() => go(to)}>{label}</button>
  );
  return (
    <div className="seg" role="tablist" aria-label="Разделы Идей">
      {tab("notes", "Заметки", "/ideas")}
      {admin && (
        <>
          {tab("digests", "Подборки", digestPath())}
          {tab("hits", "Наши хиты", "/ideas/hits")}
          {tab("all", "Все идеи", "/ideas/all")}
        </>
      )}
    </div>
  );
}

export function IdeasScreen({ me, path, go }: { me: Person; path: string; go: (to: string) => void }) {
  const m = /^\/ideas\/notes\/(\d+)$/.exec(path);
  const sel = m ? Number(m[1]) : null;
  const [tab, setTab] = useState<"ahead" | "archive">("ahead");
  const list = useApi<{ items: ListItem[]; ahead: number }>(`/notes?tab=${tab}`);
  const [toast, show] = useToast();
  // Пока пишутся Сценарии — список обновляется сам.
  const writing = list.data?.items.some((i) => i.writing);
  useEffect(() => {
    if (!writing) return;
    const t = setInterval(list.reload, 5000);
    return () => clearInterval(t);
  }, [writing, list.reload]);

  return (
    <main className="ideas">
      <header className="top">
        <div>
          <h1>Идеи</h1>
          <div className="sub">Заметки о событиях компании — ИИ напишет Сценарии и напомнит, когда пора снимать</div>
        </div>
        <span className="sp" />
        <IdeasTabs on="notes" admin={me.role === "admin"} go={go} />
      </header>
      <div className={`nx-grid${sel ? " has-sel" : ""}`}>
        <div className="nx-col">
          <NewNote
            onSaved={(id) => {
              show("Заметка сохранена — пишу 3 Сценария");
              setTab("ahead");
              list.reload();
              go(`/ideas/notes/${id}`);
            }}
          />
          <div className="head-row">
            <div className="seg">
              <button type="button" aria-pressed={tab === "ahead"} className={tab === "ahead" ? "on" : ""} onClick={() => setTab("ahead")}>
                Впереди{list.data && tab === "ahead" ? <em>{list.data.ahead}</em> : null}
              </button>
              <button type="button" aria-pressed={tab === "archive"} className={tab === "archive" ? "on" : ""} onClick={() => setTab("archive")}>Архив</button>
            </div>
          </div>
          <ErrorMsg error={list.error} />
          {list.data && !list.data.items.length && (
            <div className="nx-none">{tab === "ahead" ? "Впереди событий нет. Напиши или надиктуй первую Заметку." : "Прошедших Заметок пока нет."}</div>
          )}
          {list.data && <NoteList items={list.data.items} sel={sel} go={go} archive={tab === "archive"} />}
        </div>
        <div className="nx-col">
          {sel ? (
            <NoteDetail key={sel} id={sel} go={go} onChanged={list.reload} show={show} />
          ) : (
            <div className="card nx-none" style={{ marginTop: 0 }}>Выбери Заметку слева — здесь будут Сценарии, напоминание и Видео к ней.</div>
          )}
        </div>
      </div>
      {toast}
    </main>
  );
}

function NoteList({ items, sel, go, archive }: { items: ListItem[]; sel: number | null; go: (to: string) => void; archive: boolean }) {
  const groups: [string, ListItem[]][] = [];
  for (const i of items) {
    const g = groups.at(-1);
    if (g && g[0] === i.group) g[1].push(i);
    else groups.push([i.group, [i]]);
  }
  return (
    <>
      {groups.map(([g, rows]) => (
        <div key={g} className="nx-col" style={{ gap: 10 }}>
          <div className="nx-day"><b>{g}</b><span>{rows.length}</span></div>
          {rows.map((n) => (
            <button key={n.id} type="button" className={`nx-note${n.id === sel ? " sel" : ""}`} onClick={() => go(`/ideas/notes/${n.id}`)}>
              <div className={`nx-dt ${tone(n)}`}><b className="num">{Number(n.dayNum)}</b><small>{n.month}</small></div>
              <div style={{ minWidth: 0 }}>
                <div className="t">{n.text}</div>
                <div className="nx-m">
                  <span className={`nx-in ${untilTone(n)}`}>{n.until}</span>
                  <span>{n.author}</span>
                  {n.writing ? <span className="nx-in l">пишутся Сценарии…</span> : <span className="wic" title="Сценариев">{icons.film}{n.scenarios}<span className="vh">Сценариев</span></span>}
                  <span className="wic" title="Видео">{icons.camera}{n.videos}<span className="vh">Видео</span></span>
                  {n.language === "kz" && <span className="tag">KZ</span>}
                  {archive && <span className="nx-in d">{n.keepUntil ? `удалится ${n.keepUntil}` : "хранится всегда"}</span>}
                </div>
              </div>
            </button>
          ))}
        </div>
      ))}
    </>
  );
}

// ---------- новая Заметка: текст или 🎤 → разбор ИИ → подтверждение

function NewNote({ onSaved }: { onSaved: (id: number) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<null | "parse" | "voice" | "save">(null);
  const [err, setErr] = useState<string | null>(null);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [voice, setVoice] = useState(false);
  const [editDate, setEditDate] = useState(false);
  const rec = useRecorder();

  const parse = async () => {
    setBusy("parse");
    setErr(null);
    try {
      const p = await api<Parsed>("/notes/parse", { text });
      setParsed(p);
      setVoice(false);
      setEditDate(!p.day);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const stopRec = async () => {
    const got = await rec.stop();
    if (!got) return;
    setBusy("voice");
    setErr(null);
    try {
      const p = await api<Parsed>("/notes/voice", got);
      setText(p.heard ?? p.text);
      setParsed(p);
      setVoice(true);
      setEditDate(!p.day);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!parsed?.day) return setEditDate(true);
    setBusy("save");
    setErr(null);
    try {
      const r = await api<{ id: number }>("/notes", { text: parsed.text, day: parsed.day, language: parsed.language, voice });
      setText("");
      setParsed(null);
      onSaved(r.id);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card nx-new">
      <div className="lbl"><i />Новая Заметка</div>
      <textarea
        aria-label="Текст Заметки"
        placeholder="Например: через неделю рассрочка 0-0-24 на всё оборудование от Kaspi"
        value={text}
        maxLength={2000}
        onChange={(e) => { setText(e.target.value); setParsed(null); }}
      />
      {rec.on && (
        <div className="nx-recbar" role="status">
          <span className="nx-dot" />Запись… <span className="num">{rec.sec} с</span><span className="sp" />
          <button type="button" className="btn sm" onClick={stopRec}>Готово</button>
          <button type="button" className="btn sm ghost" onClick={rec.cancel}>Отмена</button>
        </div>
      )}
      {!parsed && (
        <div className="nx-row">
          <button type="button" className="btn p" disabled={!text.trim() || !!busy || rec.on} onClick={parse}>
            {busy === "parse" ? "Разбираю…" : "Разобрать"}
          </button>
          <button type="button" className={`btn ${rec.on ? "rec" : "ai"}`} disabled={!!busy || rec.on || !rec.supported} onClick={() => void rec.start().catch((e) => setErr(String(e?.message ?? e)))}>
            <Mic />{busy === "voice" ? "Расшифровываю…" : "Надиктовать"}
          </button>
          <span className="nx-hint">{rec.supported ? "ИИ найдёт дату события и суть" : "Запись голоса в этом браузере недоступна"}</span>
        </div>
      )}
      {parsed && (
        <div className="nx-confirm">
          <small>ИИ понял так</small>
          <p>{parsed.text}</p>
          <div className="nx-when">
            {parsed.day && !editDate ? (
              <><span>событие</span><b className="num">{dayWords(parsed.day)}</b></>
            ) : (
              <label className="nx-when" style={{ marginTop: 0 }}>
                <span>Дата события</span>
                <input type="date" value={parsed.day ?? ""} onChange={(e) => setParsed({ ...parsed, day: e.target.value || null })} />
              </label>
            )}
            {parsed.language === "kz" && <span className="tag">KZ</span>}
          </div>
          <div className="nx-row">
            <button type="button" className="btn p" disabled={!parsed.day || !!busy} onClick={save}>{busy === "save" ? "Сохраняю…" : "Сохранить"}</button>
            <button type="button" className="btn sm" onClick={() => setEditDate(true)}>Изменить дату</button>
            <button type="button" className="btn sm ghost" onClick={() => setParsed(null)}>Отмена</button>
          </div>
        </div>
      )}
      <ErrorMsg error={err} />
    </section>
  );
}

/** Запись голоса в браузере (MediaRecorder). stop() отдаёт base64 и тип записи. */
function useRecorder() {
  const [on, setOn] = useState(false);
  const [sec, setSec] = useState(0);
  const r = useRef<{ mr: MediaRecorder; chunks: Blob[]; stream: MediaStream; timer: ReturnType<typeof setInterval>; done?: (b: Blob | null) => void } | null>(null);
  const supported = typeof window !== "undefined" && "MediaRecorder" in window && !!navigator.mediaDevices?.getUserMedia;

  const release = () => {
    const cur = r.current;
    if (!cur) return;
    clearInterval(cur.timer);
    cur.stream.getTracks().forEach((t) => t.stop());
    r.current = null;
    setOn(false);
  };
  useEffect(() => release, []);

  const start = async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {
      throw new Error("Нет доступа к микрофону — разреши его в браузере");
    });
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported(t));
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    mr.onstop = () => r.current?.done?.(new Blob(chunks, { type: mr.mimeType || mime || "audio/webm" }));
    const started = Date.now();
    const timer = setInterval(() => {
      const s = Math.round((Date.now() - started) / 1000);
      setSec(s);
      if (s >= 180 && mr.state === "recording") mr.stop(); // не длиннее 3 минут
    }, 500);
    r.current = { mr, chunks, stream, timer };
    setSec(0);
    setOn(true);
    mr.start();
  };

  const stop = (): Promise<{ audio: string; mime: string } | null> =>
    new Promise((resolve) => {
      const cur = r.current;
      if (!cur) return resolve(null);
      cur.done = (blob) => {
        release();
        if (!blob || blob.size < 200) return resolve(null);
        const fr = new FileReader();
        fr.onload = () => resolve({ audio: String(fr.result).split(",")[1] ?? "", mime: blob.type });
        fr.readAsDataURL(blob);
      };
      if (cur.mr.state === "recording") cur.mr.stop();
      else cur.done(new Blob(cur.chunks, { type: cur.mr.mimeType }));
    });

  const cancel = () => {
    const cur = r.current;
    if (cur) cur.done = () => {};
    if (cur?.mr.state === "recording") cur.mr.stop();
    release();
  };
  return { on, sec, supported, start, stop, cancel };
}

// ---------- карточка Заметки

function NoteDetail({ id, go, onChanged, show }: { id: number; go: (to: string) => void; onChanged: () => void; show: (m: string) => void }) {
  const { data: n, error, reload } = useApi<View>(`/notes/${id}`);
  const [edit, setEdit] = useState<{ text: string; day: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!n?.writing) return;
    const t = setInterval(reload, 4000);
    return () => clearInterval(t);
  }, [n?.writing, reload]);

  const call = async (path: string, body: unknown = {}, msg?: string) => {
    setBusy(true);
    setErr(null);
    try {
      await api(path, body);
      reload();
      onChanged();
      if (msg) show(msg);
      return true;
    } catch (e) {
      setErr(errText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (error) return <div className="card"><ErrorMsg error={error} /></div>;
  if (!n) return <Loading card />;
  const visible = n.scenarioList;

  return (
    <>
      <section className="card">
        <button type="button" className="btn sm ghost nx-back" onClick={() => go("/ideas")} style={{ marginBottom: 10 }}>← Все Заметки</button>
        <div className="nx-dh">
          <div className={`nx-dt ${tone(n)}`}><b className="num">{Number(n.dayNum)}</b><small>{n.month}</small></div>
          <div className="nx-dtext">
            {edit ? (
              <textarea aria-label="Текст Заметки" value={edit.text} maxLength={2000} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
            ) : (
              n.text
            )}
          </div>
          {n.can.edit && !edit && (
            <div className="nx-row" style={{ marginTop: 0 }}>
              <button type="button" className="btn sm" onClick={() => setEdit({ text: n.text, day: n.day })}>Изменить</button>
              <button
                type="button"
                className="btn sm r"
                aria-label="Удалить Заметку"
                disabled={busy}
                onClick={async () => {
                  if (!confirm("Удалить Заметку вместе со Сценариями? Видео останутся, только отвяжутся.")) return;
                  if (await call(`/notes/${n.id}/delete`, {}, "Заметка удалена")) go("/ideas");
                }}
              >
                {icons.trash}
              </button>
            </div>
          )}
        </div>
        {edit && (
          <div className="nx-row">
            <label className="nx-when" style={{ marginTop: 0 }}>
              <span>Дата события</span>
              <input type="date" value={edit.day} onChange={(e) => setEdit({ ...edit, day: e.target.value })} />
            </label>
            <span className="sp" />
            <button
              type="button"
              className="btn p sm"
              disabled={busy || !edit.text.trim() || !edit.day}
              onClick={async () => { if (await call(`/notes/${n.id}`, { text: edit.text, day: edit.day }, "Заметка изменена")) setEdit(null); }}
            >
              Сохранить
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setEdit(null)}>Отмена</button>
          </div>
        )}
        <div className="nx-facts">
          <div><small>Событие</small><b>{n.weekday}, {n.dayLabel}</b><span className={`nx-in ${untilTone(n)}`} style={{ fontSize: "var(--fs-sm)" }}>{n.until}</span></div>
          <div>
            <small>Напомнить за</small>
            {n.can.edit && n.status === "ahead" ? (
              <div className="nx-step">
                <button type="button" aria-label="Меньше дней" disabled={busy || n.remindDays <= 0} onClick={() => call(`/notes/${n.id}`, { remindDays: n.remindDays - 1 })}>−</button>
                <span className="num">{n.remindDays}</span>
                <button type="button" aria-label="Больше дней" disabled={busy || n.remindDays >= 30} onClick={() => call(`/notes/${n.id}`, { remindDays: n.remindDays + 1 })}>+</button>
              </div>
            ) : (
              <b className="num">{n.remindDays}</b>
            )}
            <span className="dim" style={{ fontSize: "var(--fs-sm)" }}>дн. в 10:00 · {n.remindOn}{n.remindPassed && n.status === "ahead" ? " — уже" : ""}</span>
          </div>
          <div><small>Автор</small><b>{n.author}</b>{n.voice && <span className="dim" style={{ fontSize: "var(--fs-sm)" }}>голосом</span>}</div>
          <div><small>Язык</small><b>{n.language === "kz" ? "Казахский" : "Русский"}</b></div>
        </div>
        {n.stale && n.can.edit && (
          <div className="nx-ask" role="status">
            <span>Текст Заметки изменился — переписать Сценарии?</span>
            <span className="sp" />
            <button type="button" className="btn sm w" disabled={busy || n.writing} onClick={() => call(`/notes/${n.id}/scenarios/rewrite`, {}, "Пишу новые Сценарии")}>Переписать</button>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => call(`/notes/${n.id}/scenarios/keep`)}>Оставить</button>
          </div>
        )}
        <ErrorMsg error={err} />
      </section>

      <section className="card">
        <div className="head-row">
          <div><div className="lbl"><i />Сценарии · {visible[0]?.model ?? n.model}</div></div>
          <button type="button" className="btn ai sm" disabled={busy || n.writing} onClick={() => call(`/notes/${n.id}/scenarios/more`, {}, "Пишу ещё 3 Сценария")}>Ещё сценарии</button>
        </div>
        {n.lastError && !n.writing && <div className="msg err" style={{ marginTop: 12 }}>Сценарии не написаны: {n.lastError}</div>}
        {visible.length > 0 && (
          <div className="nx-ideas">
            {visible.map((s, i) => <ScenarioCard key={s.id} s={s} n={i + 1} onStatus={(st) => call(`/scenarios/${s.id}/status`, { status: st })} show={show} />)}
          </div>
        )}
        {n.writing && (
          <div className="nx-gen" role="status"><span className="spin" />ИИ пишет 3 Сценария — обычно минута-две. Можно уйти с экрана.</div>
        )}
        {!n.writing && !visible.length && !n.lastError && <div className="nx-none">Сценариев пока нет.</div>}
      </section>

      <section className="card">
        <div className="lbl"><i className="o" />Видео к Заметке</div>
        {n.videoList.length ? (
          <div className="nx-vids">
            {n.videoList.map((v) => {
              const body = (
                <>
                  <Thumb id={v.id} thumb={v.thumb} className="th" />
                  <div style={{ minWidth: 0 }}><b>{v.title}</b><small>{v.statusLabel} · {v.author}</small></div>
                </>
              );
              return v.open ? (
                <a key={v.id} href={`/videos/${v.id}`} className="nx-vrow" onClick={(e) => { e.preventDefault(); go(`/videos/${v.id}`); }}>{body}</a>
              ) : (
                <div key={v.id} className="nx-vrow">{body}</div>
              );
            })}
          </div>
        ) : (
          <div className="nx-none">
            Видео пока нет. Привязать — при загрузке («К Заметке?») в боте или панели, либо в карточке Видео. Текст Заметки станет подсказкой для Текстов публикации.
          </div>
        )}
      </section>
    </>
  );
}

/** origin и go — на вкладке «Все идеи»: откуда Сценарий. */
export function ScenarioCard({ s, n, onStatus, show, origin, go }: { origin?: { label: string; to: string | null }; go?: (to: string) => void; s: Scenario; n: number; onStatus: (st: Scenario["status"]) => void; show: (m: string) => void }) {
  const label = STATUS.find(([k]) => k === s.status)![1];
  return (
    <article className={`nx-idea ${s.status === "work" ? "work" : s.status === "rejected" ? "rejected" : ""}`}>
      <div className="nx-ih"><span className="n num">{n}</span><b>{s.title}</b></div>
      {origin && <div className="sub clamp1" style={{ marginTop: 0 }} title={origin.label}>{origin.to && go ? <Link to={origin.to} go={go}>{origin.label} →</Link> : origin.label}</div>}
      <div className="nx-hook"><small>Зацепка</small>{s.hook}</div>
      <div className="nx-shot">
        <small>Что снимать</small>
        <ol>{s.shots.map((x, i) => <li key={i}>{x}</li>)}</ol>
      </div>
      <div className="nx-shot"><small>Текст за кадром</small><p>{s.voiceover}</p></div>
      {!!s.basedOn?.length && (
        <div className="nx-shot">
          <small>По мотивам</small>
          {s.basedOn.map((r) => <p key={r.id}><a href={r.url} target="_blank" rel="noreferrer noopener">{r.title}</a></p>)}
        </div>
      )}
      <div className="nx-meta">
        <span className="tag num">{s.durationSec} с</span>
        {s.platformNames.map((p) => <span key={p} className="tag">{p}</span>)}
      </div>
      <div className="nx-ia">
        <label className={`nx-status ${s.status}`} style={{ position: "relative" }}>
          {label}
          <select
            aria-label="Статус Сценария"
            value={s.status}
            onChange={(e) => onStatus(e.target.value as Scenario["status"])}
            style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer" }}
          >
            {STATUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <span className="sp" />
        <button
          type="button"
          className="btn sm"
          onClick={() => navigator.clipboard?.writeText(s.copy).then(() => show("Сценарий скопирован"), () => show("Не получилось скопировать"))}
        >
          Скопировать
        </button>
      </div>
    </article>
  );
}
