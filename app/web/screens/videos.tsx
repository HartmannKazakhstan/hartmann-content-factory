// Видео (тикет 27): лента-доска по статусам, архив, карточка Видео — по образцам panel-dark, video-card-dark, mobile-dark.
import { useEffect, useState, type ReactNode } from "react";
import { fmtDuration, fmtSize, PLATFORM_MAX_MB } from "../../src/domain/intake.ts";
import { LANG_LABEL, PLATFORM_ABBR, PLATFORM_NAMES } from "../../src/domain/settings.ts";
import { LANG_CHOICES, LANG_SHORT, MAX_CHARS, composePost } from "../../src/domain/texts.ts";
import { PLATFORMS, type Platform } from "../../src/domain/types.ts";
import { icons } from "../icons.tsx";
import { ApiError, ErrorMsg, Link, Loading, api, fmtTime, todayLine, Thumb, useApi, useToast, type Person, type ThumbInfo } from "../lib.tsx";
import { draftAlive, editDraft, type Draft } from "../drafts.ts";
import { Header } from "./shell.tsx";
import { MoveSheet } from "./calendar.tsx";
import { PubNumbers } from "./reports.tsx";
import type { VideoStats } from "../../src/services/reports.ts";
import { ChoiceForm, emptyChoice, choiceBody, type ChoiceState } from "./upload.tsx";

type Card = {
  id: number;
  title: string;
  author: string;
  status: string;
  statusLabel: string;
  column: string;
  when: string;
  platforms: Platform[];
  source: "bot" | "panel";
  createdAt: string;
  statusAt: string;
  /** Статусы Публикаций (тикет 30): точки на доске. */
  pubs?: Partial<Record<Platform, string>>;
  pubError?: boolean;
  /** Кадр текущей версии (тикет 44). */
  thumb: ThumbInfo | null;
};
type Board = {
  columns: { id: string; title: string; items: Card[] }[];
  counts: { all: number; waiting: number; live: number; errors: number };
};

/** Цвет статуса: оранжевый — ждёт, салатовый — вышло/готово, синий — выходит, красный — ошибка. */
export function statusTone(status: string): string {
  if (status === "texts_error") return "er";
  if (status === "awaiting_approval" || status === "rework" || status === "draft") return "wt";
  if (status === "approved" || status === "texts_pending") return "go";
  if (status === "completed") return "ok";
  return "pl";
}

const PUB_DOT: Record<string, [string, string]> = {
  published: ["ok", "вышла"], error: ["er", "ошибка"], waiting_connection: ["wt", "ждёт подключения"], publishing: ["go", "публикуется"],
  scheduled: ["pl", "запланирована"], cancelled: ["", "отменена"], deleted: ["", "удалена"],
};

/** Выход по Площадкам: буквы Площадки, цвет и форма рамки — состояние; ошибки ещё и словами. */
function Dots({ platforms, pubs }: { platforms: Platform[]; pubs?: Partial<Record<Platform, string>> }) {
  const rows = PLATFORMS.filter((p) => platforms.includes(p) || pubs?.[p]).map((p) => {
    const s = pubs?.[p];
    const [cls, label] = s ? PUB_DOT[s] ?? ["wt", s] : ["", "выбрана"];
    return { p, cls, label };
  });
  if (rows.length === 0) return null;
  const count = (cls: string) => rows.filter((r) => r.cls === cls).length;
  const ok = count("ok"), bad = count("er"), wait = rows.filter((r) => r.label === "ждёт подключения").length;
  return (
    <>
      <ul className="plats" aria-label="Площадки">
        {rows.map(({ p, cls, label }) => (
          <li key={p} className={cls} title={`${PLATFORM_NAMES[p]}: ${label}`}><span aria-hidden="true">{PLATFORM_ABBR[p]}</span><span className="vh">{PLATFORM_NAMES[p]}: {label}</span></li>
        ))}
      </ul>
      {pubs && Object.keys(pubs).length > 0 && (
        <div className="plats-sum num" aria-hidden="true">
          вышло {ok} из {rows.length}{bad ? <span className="er"> · ошибок {bad}</span> : null}{wait ? ` · не подключено ${wait}` : ""}
        </div>
      )}
    </>
  );
}

// ---------- главная: доска (компьютер) и список с фильтрами (телефон)

const FILTERS: [string, string, (c: Card) => boolean, keyof Board["counts"]][] = [
  ["all", "Все", () => true, "all"],
  ["waiting", "Ждут", (c) => c.column === "waiting" || c.column === "rework", "waiting"],
  ["live", "Выходят", (c) => c.column === "live", "live"],
  ["errors", "Ошибки", (c) => c.status === "texts_error" || !!c.pubError, "errors"],
];

export function Home({ me, go, extra }: { me: Person; go: (to: string) => void; extra?: ReactNode }) {
  const { data, error } = useApi<Board>("/videos/board");
  const [filter, setFilter] = useState("all");
  const all = data?.columns.flatMap((c) => c.items) ?? [];
  const f = FILTERS.find((x) => x[0] === filter)!;
  return (
    <main>
      <Header title={me.role === "admin" ? "Контент-завод" : "Мои Видео"} sub={`Hartmann Kazakhstan · ${todayLine()}`}>
        <Link to="/videos/archive" go={go} className="btn">Архив</Link>
        <Link to="/upload" go={go} className="btn p hide-sm">{icons.plus}Загрузить Видео</Link>
      </Header>
      <ErrorMsg error={error} />
      <section className="card only-wide">
        <div className="lbl"><i />Видео{me.role !== "admin" && " · только ваши"}</div>
        <div className="board">
          {!data && !error && [1, 2, 3, 4, 5].map((n) => <Loading key={n} lines={3} />)}
          {(data?.columns ?? []).map((c) => (
            <div key={c.id} className={`col ${c.id === "waiting" ? "wait" : c.id === "live" ? "live" : ""}`}>
              <h3>{c.title}<span className="num">{c.items.length}</span></h3>
              {c.items.length === 0 && <div className="empty">пусто</div>}
              {c.items.map((v) => (
                <a key={v.id} className="v" href={`/videos/${v.id}`} onClick={(e) => { e.preventDefault(); go(`/videos/${v.id}`); }}>
                  <Thumb id={v.id} thumb={v.thumb} />
                  <div className="tt">{v.title}</div>
                  <div className="mt">{v.author} · {v.when}</div>
                  {c.id === "drafts" || c.id === "done" ? <span className={`pill ${statusTone(v.status)}`}>{v.statusLabel}</span> : null}
                  <Dots platforms={v.platforms} pubs={v.pubs} />
                </a>
              ))}
            </div>
          ))}
        </div>
      </section>

      <section className="only-narrow stack" style={{ gap: 10 }}>
        <div className="fchips">
          {FILTERS.map(([id, label, , key]) => (
            <button key={id} type="button" aria-pressed={filter === id} className={`fchip ${filter === id ? "on" : ""}`} onClick={() => setFilter(id)}>
              {label} <em className="num" style={key === "errors" && data?.counts.errors ? { color: "var(--red2)" } : undefined}>{data?.counts[key] ?? 0}</em>
            </button>
          ))}
        </div>
        {!data && !error && <Loading lines={6} />}
        {data && all.filter(f[2]).length === 0 && <div className="empty">Пусто. Пришлите Видео боту или нажмите «Загрузить».</div>}
        {all.filter(f[2]).map((v) => (
          <a key={v.id} className="vi" href={`/videos/${v.id}`} onClick={(e) => { e.preventDefault(); go(`/videos/${v.id}`); }}>
            <Thumb id={v.id} thumb={v.thumb} />
            <div style={{ minWidth: 0 }}>
              <b>{v.title}</b>
              <small>{v.author} · {fmtTime(v.createdAt)}</small>
              <span className={`st ${statusTone(v.status)}`}>{v.statusLabel}{v.platforms.length ? ` · ${v.platforms.length} из 6` : ""}</span>
            </div>
          </a>
        ))}
        <Link to="/upload" go={go} className="fab">{icons.plus}Загрузить</Link>
      </section>
      {extra}
    </main>
  );
}

// ---------- архив: таблица с поиском и фильтрами по статусу и Оператору

type Archive = { items: Card[]; authors: { id: number; name: string; role: string }[]; statuses: { id: string; label: string }[] };

export function ArchiveScreen({ me, go }: { me: Person; go: (to: string) => void }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [author, setAuthor] = useState("");
  const params = new URLSearchParams(Object.entries({ q: query, status, author }).filter(([, v]) => v));
  const { data, error } = useApi<Archive>(`/videos/archive${params.size ? `?${params}` : ""}`);
  const [more, setMore] = useState<{ key: string; items: Card[] }>({ key: "", items: [] });
  const key = params.toString();
  const rows = [...(data?.items ?? []), ...(more.key === key ? more.items : [])];
  const loadMore = async () => {
    const last = rows.at(-1);
    if (!last) return;
    const p = new URLSearchParams(params);
    p.set("before", String(last.id));
    const next = await api<Archive>(`/videos/archive?${p}`);
    setMore((m) => ({ key, items: [...(m.key === key ? m.items : []), ...next.items] }));
  };
  return (
    <main>
      <Link to="/" go={go} className="crumb"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>Все Видео</Link>
      <Header title="Архив Видео" sub={me.role === "admin" ? "Все Видео: на доске «Готово» — только последние 7 дней, здесь — всё." : "Ваши Видео за всё время."} />
      <section className="card">
        <form className="filters" onSubmit={(e) => { e.preventDefault(); setQuery(q); }}>
          <input type="search" aria-label="Поиск по архиву" placeholder="Поиск: название, комментарий…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="Статус" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Все статусы</option>
            {data?.statuses.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
          {me.role === "admin" && (
            <select aria-label="Оператор" value={author} onChange={(e) => setAuthor(e.target.value)}>
              <option value="">Все люди</option>
              {data?.authors.map((a) => <option key={a.id} value={a.id}>{a.name}{a.role === "admin" ? " (Админ)" : ""}</option>)}
            </select>
          )}
          <button className="btn">Найти</button>
        </form>
        <ErrorMsg error={error} />
        <div className="tbl-wrap" style={{ marginTop: 16 }}>
          <table className="arch">
            <thead><tr><th>Видео</th><th>Автор</th><th>Статус</th><th>Получено</th><th className="hide-sm">Площадки</th></tr></thead>
            <tbody>
              {rows.map((v) => (
                <tr key={v.id} onClick={() => go(`/videos/${v.id}`)}>
                  <td><a href={`/videos/${v.id}`} onClick={(e) => { e.preventDefault(); go(`/videos/${v.id}`); }}>{v.title}</a></td>
                  <td style={{ whiteSpace: "nowrap" }}>{v.author}</td>
                  <td><span className={`st ${statusTone(v.status)}`}>{v.statusLabel}</span></td>
                  <td className="dim num" style={{ whiteSpace: "nowrap" }}>{fmtTime(v.createdAt)}</td>
                  <td className="dim hide-sm">{v.platforms.map((p) => PLATFORM_ABBR[p]).join(" · ") || "—"}</td>
                </tr>
              ))}
              {data && rows.length === 0 && <tr><td colSpan={5} className="dim">Ничего не найдено</td></tr>}
            </tbody>
          </table>
        </div>
        {rows.length >= 100 && rows.length % 100 === 0 && <button className="btn" style={{ marginTop: 16 }} onClick={loadMore}>Показать ещё</button>}
      </section>
    </main>
  );
}

// ---------- карточка Видео

type FileV = { version: number; name: string; size: number; container: string; codec: string; width: number | null; height: number | null; durationSec: number | null; source: string; addedBy: string; createdAt: string; deletedAt: string | null };
export type VideoFull = Card & {
  comment: string;
  time: { kind: string | null; at: string | null; label: string };
  choiceStep: string | null;
  authorRole: string;
  authorMode: string;
  language: string | null;
  platformLanguages: Record<Platform, "ru" | "kz" | "both">;
  enabledPlatforms: Platform[];
  files: FileV[];
  /** Когда файлы удалятся по сроку хранения (только у Завершено / Отклонено / Отозвано). */
  filesDeleteAt: string | null;
  texts: Texts;
  approval: Approval;
  publications: Partial<Record<Platform, Pub>>;
  /** Цифры вышедших Публикаций (тикет 38). */
  stats: Partial<Record<Platform, VideoStats>>;
  can: { replace: boolean; finishChoice: boolean; deleteDraft: boolean };
  /** Заметка (тикет 46): привязанная и выбор для привязки. */
  note?: { linked: { id: number; text: string; dayLabel: string; until: string } | null; choices: { id: number; label: string }[]; canChange: boolean };
};

/** Публикация на Площадке (тикет 30). */
export type Pub = {
  id: number;
  status: "scheduled" | "publishing" | "published" | "error" | "waiting_connection" | "cancelled" | "deleted";
  statusLabel: string;
  scheduledAt: string;
  nextAttemptAt: string | null;
  attempts: number;
  url: string | null;
  publishedAt: string | null;
  error: string | null;
  /** Ждёт решения о тексте: файл заменили (тикет 51). */
  waitsTexts: boolean;
  textUpdatedAt: string | null;
  method: string;
  connection: string;
  editAfter: boolean;
  updateLabel: string | null;
  noEditNote: string | null;
  noDeleteNote: string | null;
  can: { retry: boolean; cancel: boolean; updateText: boolean; connect: boolean; delete: boolean; move: boolean };
};

export type Decision = { kind: string; label: string; comment: string; by: string; fileVersion: number | null; at: string };
export type Approval = {
  approvedAt: string | null;
  exits: Partial<Record<Platform, string>>;
  reworkComment: string | null;
  decisions: Decision[];
  /** Файл заменён после текстов (тикет 51): на каких Площадках текст по прежнему файлу. */
  newFile: boolean;
  staleTexts: Platform[];
  can: { decide: boolean; withdraw: boolean; resubmit: boolean; rewriteByFile: boolean; keepTexts: boolean };
};

export type TextItem = {
  platform: Platform;
  language: "ru" | "kz" | "both";
  languageLabel: string;
  title: string;
  body: string;
  signature: string;
  hashtags: string[];
  full: string;
  model: string;
  editedBy: string | null;
  updatedAt: string | null;
  working: boolean;
  error: string | null;
};
export type Texts = {
  transcript: string | null;
  transcriptLangs: string[];
  textsError: string | null;
  working: boolean;
  workingAll: boolean;
  rewriteError: string | null;
  items: TextItem[];
  can: { edit: boolean; retry: boolean };
};

const modeLabel = (v: VideoFull) => (v.authorRole === "admin" ? "Админ — без Одобрения" : v.authorMode === "immediate" ? "Режим «сразу»" : "Режим «после Одобрения»");

function langSummary(v: VideoFull): string {
  if (v.language === "ru" || v.language === "kz" || v.language === "both") return LANG_SHORT[v.language];
  const langs = [...new Set(v.platforms.map((p) => v.platformLanguages[p]))];
  if (langs.length === 0) return "—";
  if (langs.length === 1) return LANG_LABEL[langs[0]!] === "Оба" ? "RU + KZ" : langs[0]!.toUpperCase();
  return "по Площадкам";
}

export function VideoScreen({ id, go }: { id: number; go: (to: string) => void }) {
  const { data: v, error, reload } = useApi<VideoFull>(`/videos/${id}`);
  const [toast, show] = useToast();
  const [confirmDel, setConfirmDel] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [actErr, setActErr] = useState<string | null>(null);
  // Пока ИИ пишет тексты или Публикация выходит — обновляем карточку раз в 3 секунды.
  const working = (v?.texts.working ?? false) || Object.values(v?.publications ?? {}).some((p) => p.status === "publishing"
    || (p.status === "scheduled" && new Date(p.scheduledAt).getTime() < Date.now() + 60_000));
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(reload, 3000);
    return () => clearInterval(timer);
  }, [working, reload]);
  if (!v) return <main><Link to="/" go={go} className="crumb">← Все Видео</Link><ErrorMsg error={error} /></main>;
  const file = v.files[0];
  const del = async () => {
    await api(`/videos/${v.id}/delete`, {});
    go("/");
  };
  /** Действие с текстами: запрос, затем свежая карточка. */
  const act = async (key: string, path: string, body: unknown, done?: string) => {
    setBusy(key);
    setActErr(null);
    try {
      await api(`/videos/${v.id}/texts${path}`, body);
      if (done) show(done);
      reload();
      return true;
    } catch (e) {
      setActErr((e as ApiError).message);
      return false;
    } finally {
      setBusy(null);
    }
  };
  return (
    <main>
      <Link to="/" go={go} className="crumb"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>Все Видео</Link>
      <header className="top">
        <div style={{ minWidth: 0 }}>
          <h1>{v.title}</h1>
          <div className="sub meta">
            <span className={`pill ${statusTone(v.status)}`}>{v.statusLabel}</span>
            <span>{v.author} · получено {fmtTime(v.createdAt)} {v.source === "bot" ? "от бота" : "из панели"} · {modeLabel(v)}</span>
          </div>
        </div>
        <div className="sp" />
        {v.can.deleteDraft && (confirmDel
          ? <><button className="btn" onClick={() => setConfirmDel(false)}>Отмена</button><button className="btn r" onClick={del}>Да, удалить Черновик</button></>
          : <button className="btn r" onClick={() => setConfirmDel(true)}>Удалить Черновик</button>)}
        {v.can.replace && <Link to={`/videos/${v.id}/replace`} go={go} className="btn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 16v4h16v-4M12 4v12M7 9l5-5 5 5" /></svg>Заменить файл</Link>}
        {v.approval.can.decide && <Link to={`/approval/${v.id}`} go={go} className="btn p"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>Решить</Link>}
      </header>

      <ApprovalActions v={v} busy={busy} setBusy={setBusy} onDone={(m) => { show(m); reload(); }} />

      <section className="card vtop">
        <div className="video">
          {file && !file.deletedAt ? <video controls playsInline preload="metadata" poster={`/api/videos/${v.id}/thumb?v=${file.version}`} src={`/api/videos/${v.id}/file?v=${file.version}`} /> : null}
          {file?.deletedAt ? <>
            <img className="gone-poster" src={`/api/videos/${v.id}/thumb?v=${file.version}`} alt="" onError={(e) => (e.currentTarget.style.visibility = "hidden")} />
            <span className="gone">Файл удалён {fmtTime(file.deletedAt)} по сроку хранения</span>
          </> : null}
          {file?.durationSec ? <span className="dur num">{fmtDuration(file.durationSec)}</span> : null}
        </div>
        <div style={{ minWidth: 0 }}>
          <div className="lbl"><i />О Видео</div>
          <div className="facts">
            <div className="fact"><small>Автор</small><b>{v.author}</b></div>
            <div className="fact"><small>Выход</small><b className="num">{v.status === "draft" ? "не выбран" : v.time.label}</b></div>
            <div className="fact">
              <small>Язык</small>
              <div className="ln">
                <b>{langSummary(v)}</b>
                {v.texts.can.edit && !langOpen && <button type="button" className="link" onClick={() => setLangOpen(true)}>Сменить</button>}
              </div>
            </div>
            <div className="fact"><small>Файл</small><div className="ln"><b>версия {file?.version ?? "—"}</b><span className="num dim">{file ? (file.deletedAt ? "удалён" : fmtSize(file.size)) : ""}</span></div></div>
          </div>
          <div className="note"><small>Комментарий {v.authorRole === "admin" ? "Админа" : "Оператора"}</small>{v.comment || <span className="dim">без комментария</span>}</div>
          {v.note && (v.note.linked || (v.note.canChange && v.note.choices.length > 0)) && (
            <NoteLink v={v} go={go} onDone={(linked) => { show(linked ? "Видео привязано к Заметке" : "Видео отвязано от Заметки"); reload(); }} />
          )}
          {v.approval.reworkComment && (
            <div className="note rw"><small>{v.status === "rework" ? "На Доработке · что поправить" : "Было на Доработке"}</small>{v.approval.reworkComment}</div>
          )}
          {langOpen && (
            <div className="langpick">
              <div className="sub">Язык текстов для этого Видео — все тексты перепишет ИИ:</div>
              <div className="seg wrap">
                {LANG_CHOICES.map((c) => (
                  <button key={c.id} type="button" disabled={!!busy} aria-pressed={(v.language ?? "auto") === c.id}
                    className={(v.language ?? "auto") === c.id ? "on" : ""}
                    onClick={async () => {
                      if ((v.language ?? "auto") === c.id) return setLangOpen(false);
                      if (await act("lang", "/language", { language: c.id }, "Язык сменён — ИИ переписывает тексты")) setLangOpen(false);
                    }}>{c.label}</button>
                ))}
              </div>
              <div><button type="button" className="btn sm" onClick={() => setLangOpen(false)}>Отмена</button></div>
            </div>
          )}
          {file && (
            <div className="sub" style={{ marginTop: 12 }}>
              {[file.container, file.codec, file.width && file.height ? `${file.width}×${file.height}` : "", fmtDuration(file.durationSec)].filter(Boolean).join(" · ")}
              {!file.deletedAt && v.filesDeleteAt && <> · файл удалится {fmtTime(v.filesDeleteAt).replace(/ \d\d:\d\d$/, "")}</>}
            </div>
          )}
        </div>
      </section>

      {v.can.finishChoice ? (
        <FinishChoice v={v} onDone={() => { show("Выбор сохранён — Видео ушло готовить тексты"); reload(); }} />
      ) : (
        <section className="card">
          <div className="lbl"><i />Площадки и время · {v.platforms.length} из 6</div>
          <div className="pchips" style={{ marginTop: 14 }}>
            {PLATFORMS.map((p) => (
              <span key={p} className={`pchip ${v.platforms.includes(p) ? "on" : "off"}`}><span className="ico">{PLATFORM_ABBR[p]}</span>{PLATFORM_NAMES[p]}</span>
            ))}
          </div>
          <div className="sub" style={{ marginTop: 12 }}>
            Выход: <b style={{ color: "var(--txt)" }}>{v.time.label}</b>.
          </div>
        </section>
      )}

      {v.status !== "draft" && (
        <TextsBlock v={v} busy={busy} error={actErr} act={act} pubAct={async (id, what, body, done) => {
          setBusy(`pub-${id}-${what}`);
          setActErr(null);
          try {
            await api(`/publications/${id}/${what}`, body);
            if (done) show(done);
            reload();
            return true;
          } catch (e) {
            setActErr((e as ApiError).message);
            return false;
          } finally {
            setBusy(null);
          }
        }} moved={(msg) => { show(msg); reload(); }} go={go} />
      )}

      {v.approval.decisions.length > 0 && <DecisionsCard items={v.approval.decisions} />}

      <section className="card">
        <div className="lbl"><i />История файла · {v.files.length} {v.files.length === 1 ? "версия" : "версии"}</div>
        <div className="tbl-wrap" style={{ marginTop: 8 }}>
          <table>
            <thead><tr><th>Версия</th><th>Файл</th><th>Размер</th><th className="hide-sm">Видео</th><th>Кто и откуда</th><th>Когда</th></tr></thead>
            <tbody>
              {v.files.map((f, i) => (
                <tr key={f.version}>
                  <td className="num">{f.version} {i === 0 && <span className="tag lime">текущая</span>} {f.deletedAt && <span className="tag">удалён</span>}</td>
                  <td style={{ wordBreak: "break-all" }}>{f.name}</td>
                  <td className="num" style={{ whiteSpace: "nowrap" }}>{fmtSize(f.size)}</td>
                  <td className="dim hide-sm" style={{ whiteSpace: "nowrap" }}>{[f.codec, f.width && f.height ? `${f.width}×${f.height}` : "", fmtDuration(f.durationSec)].filter(Boolean).join(" · ")}</td>
                  <td>{f.addedBy} · {f.source === "bot" ? "бот" : "панель"}</td>
                  <td className="dim num" style={{ whiteSpace: "nowrap" }}>{fmtTime(f.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {v.can.replace && <div className="sub" style={{ marginTop: 12 }}>Заменить файл можно и в Telegram: пришлите новый файл ответом на сообщение бота об этом Видео.</div>}
      </section>
      {toast}
    </main>
  );
}

// ---------- Тексты публикации (тикет 28): по образцу блока «Публикации» в video-card-dark

const icon = {
  edit: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>,
  redo: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 10-2.3 5.7M20 5v6h-6" /></svg>,
  warn: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 9v4M12 17h.01M10.3 3.9L2 18a2 2 0 001.7 3h16.6a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" /></svg>,
};

type Act = (key: string, path: string, body: unknown, done?: string) => Promise<boolean>;

const LANG_NAME: Record<string, string> = { ru: "русский", kk: "казахский", kz: "казахский", en: "английский" };

type PubAct = (id: number, what: "retry" | "cancel" | "text" | "delete", body: unknown, done?: string) => Promise<boolean>;

const plural = (n: number) => (n === 1 ? "Площадка" : n >= 2 && n <= 4 ? "Площадки" : "Площадок");

function TextsBlock({ v, busy, error, act, pubAct, moved, go }: { v: VideoFull; busy: string | null; error: string | null; act: Act; pubAct: PubAct; moved: (msg: string) => void; go: (to: string) => void }) {
  const t = v.texts;
  const heard = t.transcriptLangs.map((l) => LANG_NAME[l] ?? l).join(", ");
  const hasPubs = Object.keys(v.publications).length > 0;
  return (
    <>
      <div className="lbl"><i />{hasPubs ? "Публикации" : "Тексты публикации"} · {t.items.length} {plural(t.items.length)}</div>
      {v.status === "texts_pending" && (
        <section className="card working">
          <span className="spin" aria-hidden />
          <div>
            <b>ИИ пишет тексты</b>
            <div className="sub">Расшифровка звука, затем короткие тексты для каждой Площадки. Обычно меньше минуты — карточка обновится сама.</div>
          </div>
        </section>
      )}
      {v.status === "texts_error" && (
        <section className="card stack">
          <div className="errbox"><small>Ошибка текстов · что случилось</small>{t.textsError ?? "неизвестная ошибка"}</div>
          {t.can.retry
            ? <div><button className="btn p" disabled={!!busy} onClick={() => act("retry", "/retry", {}, "Повторяем — ИИ снова пишет тексты")}>{icon.redo}Повторить</button></div>
            : <div className="sub">Повторить может автор Видео или Админ.</div>}
        </section>
      )}
      <ErrorMsg error={error} />
      {t.rewriteError && <div className="msg err">Не удалось переписать тексты: {t.rewriteError}</div>}
      {t.items.some((i) => i.body) && (
        <section className="pubs">
          {t.items.map((i) => <TextCard key={i.platform} v={v} item={i} busy={busy} act={act} pub={v.publications[i.platform]} pubAct={pubAct} moved={moved} go={go} />)}
        </section>
      )}
      {t.transcript !== null && (
        <details className="card transcript">
          <summary><span className="lbl" style={{ margin: 0 }}><i />Расшифровка звука{heard ? ` · речь: ${heard}` : ""}</span></summary>
          <div className="txt" style={{ marginTop: 12, whiteSpace: "pre-wrap" }}>{t.transcript || <span className="dim">Речи в Видео нет — тексты написаны по комментарию.</span>}</div>
        </details>
      )}
    </>
  );
}

const PUB_TONE: Record<Pub["status"], string> = { scheduled: "pl", publishing: "go", published: "ok", error: "er", waiting_connection: "wt", cancelled: "", deleted: "" };

/** Строка под названием Площадки: когда вышла, когда выйдет, какая попытка. */
function pubWhen(p: Pub): string {
  if (p.status === "published") return `вышла ${fmtTime(p.publishedAt!)}${p.textUpdatedAt ? ` · текст обновлён ${fmtTime(p.textUpdatedAt)}` : ""}`;
  if (p.waitsTexts) return "ждёт решения о тексте";
  if (p.status === "scheduled" && p.attempts) return `повтор ${p.attempts} из 3 · ${p.nextAttemptAt ? fmtTime(p.nextAttemptAt) : "сейчас"}`;
  if (p.status === "scheduled") return new Date(p.scheduledAt).getTime() <= Date.now() + 30_000 ? "выходит сейчас" : `выход ${fmtTime(p.scheduledAt)}`;
  if (p.status === "publishing") return p.attempts ? `повтор ${p.attempts} из 3 · сейчас` : p.method === "buffer" ? "загрузка через Buffer" : "загрузка на Площадку";
  if (p.status === "error") return `попыток: ${p.attempts}`;
  if (p.status === "waiting_connection") return p.error ?? "Площадка не подключена";
  if (p.status === "deleted") return "удалена с Площадки";
  return "отменена";
}

function TextCard({ v, item: i, busy, act, pub, pubAct, moved, go }: { v: VideoFull; item: TextItem; busy: string | null; act: Act; pub?: Pub; pubAct: PubAct; moved: (msg: string) => void; go: (to: string) => void }) {
  const [moving, setMoving] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  // Пока поле было открыто, текст переписали («по новому файлу», смена языка) — старая правка его не затрёт (тикет 51).
  const edit = draft && draftAlive(i, draft) ? draft : null;
  const setEdit = (d: Draft | null) => setDraft(d);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const out = pub?.status === "published" || pub?.status === "publishing";
  const can = v.texts.can.edit && !out && pub?.status !== "cancelled" && pub?.status !== "deleted";
  const canUpdate = !!pub?.can.updateText;
  const max = MAX_CHARS[i.platform];
  const draftTags = edit ? edit.hashtags.split(/[\s,;]+/).filter(Boolean).map((w) => (w.startsWith("#") ? w : `#${w}`)) : [];
  const len = edit ? composePost({ body: edit.body.trim(), signature: edit.signature.trim(), hashtags: draftTags }).length : i.full.length;
  const who = i.editedBy ? `поправил(а) ${i.editedBy}` : i.model ? `ИИ · ${i.model}` : "";
  const save = async () => {
    if (!edit) return;
    const { base: _, ...fields } = edit;
    const ok = pub?.status === "published"
      ? await pubAct(pub.id, "text", fields, `${PLATFORM_NAMES[i.platform]}: текст обновлён на Площадке`)
      : await act(`save-${i.platform}`, `/${i.platform}`, fields, `${PLATFORM_NAMES[i.platform]}: текст сохранён`);
    if (ok) setEdit(null);
  };
  return (
    <div className={`pub ${pub?.status === "error" ? "err" : ""}`}>
      <div className="ph">
        <span className="ico">{PLATFORM_ABBR[i.platform]}</span>
        <div style={{ minWidth: 0 }}>
          <b>{PLATFORM_NAMES[i.platform]}</b>
          <div className="when num">{pub ? pubWhen(pub) : `${i.languageLabel}${who ? ` · ${who}` : ""}`}</div>
        </div>
        {pub && !i.working
          ? <span className={`pill ${PUB_TONE[pub.status]}`} style={{ marginLeft: "auto" }}>{pub.statusLabel}</span>
          : i.working
            ? <span className="pill go" style={{ marginLeft: "auto" }}>ИИ пишет…</span>
            : <span className={`pill num ${len > max ? "er" : ""}`} style={{ marginLeft: "auto" }} title="Символов в посте / лимит Площадки">{len} / {max}</span>}
        {pub?.url && pub.status !== "deleted" && <a className="open" href={pub.url} target="_blank" rel="noopener noreferrer">Открыть<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" /></svg></a>}
      </div>
      {pub?.status === "publishing" && <div className="pbar" aria-hidden><div /></div>}
      {pub?.status === "error" && <div className="errbox"><small>Что случилось</small>{pub.error}. Сервис повторил 3 раза за 30 минут.</div>}
      {(pub?.status === "scheduled" || pub?.status === "publishing") && pub.attempts > 0 && pub.error && <div className="errbox"><small>Попытка {pub.attempts} не удалась · повтор через 10 мин</small>{pub.error}</div>}
      {i.error && <div className="errbox"><small>Не удалось переписать</small>{i.error}</div>}
      {edit ? (
        <div className="stack" style={{ gap: 10 }}>
          {i.platform === "youtube" && (
            <label className="fld"><span>Заголовок</span><input type="text" value={edit.title} maxLength={100} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></label>
          )}
          <label className="fld"><span>{i.platform === "youtube" ? "Описание" : "Текст"}</span><textarea rows={5} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></label>
          <label className="fld"><span>Подпись</span><input type="text" value={edit.signature} onChange={(e) => setEdit({ ...edit, signature: e.target.value })} /></label>
          <label className="fld"><span>Хештеги</span><input type="text" value={edit.hashtags} placeholder="#диагностика #автосервис" onChange={(e) => setEdit({ ...edit, hashtags: e.target.value })} /></label>
          <div className="acts">
            <button className="btn sm p" disabled={!!busy} onClick={save}>{pub?.status === "published" ? pub.updateLabel ?? "Обновить" : "Сохранить"}</button>
            <button className="btn sm" onClick={() => setEdit(null)}>Отмена</button>
          </div>
        </div>
      ) : i.body ? (
        <div className="txt">
          {i.title && <div className="t">{i.title}</div>}
          <div style={{ whiteSpace: "pre-wrap" }}>{i.body}</div>
          {i.signature && <div className="sig">{i.signature}</div>}
          {i.hashtags.length > 0 && <div className="h">{i.hashtags.join(" ")}</div>}
        </div>
      ) : (
        <div className="sub">Текст появится, когда ИИ закончит.</div>
      )}
      {pub?.status === "published" && (v.stats[i.platform]
        ? <PubNumbers n={v.stats[i.platform]!} />
        : <div className="pub-n sub">Цифры появятся после ближайшего ночного сбора.</div>)}
      {pub?.status === "published" && (pub.noEditNote || pub.noDeleteNote) && (
        <div className="warn">{icon.warn}{pub.noEditNote && pub.noDeleteNote
          ? `${PLATFORM_NAMES[i.platform]}: править и удалять вышедший пост можно только в приложении.`
          : pub.noEditNote ?? pub.noDeleteNote}</div>
      )}
      {pub?.status === "waiting_connection" && <div className="warn">{icon.warn}Публикация выйдет сама сразу после подключения Площадки.</div>}
      {!edit && i.body && (can || canUpdate || pub?.can.cancel || pub?.can.retry || pub?.can.connect || pub?.can.delete || pub?.can.move) && (
        <div className="acts">
          {(can || canUpdate) && <button className="btn sm" disabled={i.working} onClick={() => setEdit(editDraft(i, undefined, {}))}>{icon.edit}Править тексты</button>}
          {can && <button className="btn sm ai" disabled={i.working || !!busy} onClick={() => act(`rw-${i.platform}`, `/${i.platform}/rewrite`, {}, `${PLATFORM_NAMES[i.platform]}: ИИ пишет другой вариант`)}>{icon.redo}Переписать ИИ</button>}
          {pub?.can.move && <button className="btn sm" disabled={!!busy} onClick={() => setMoving(true)}>{icons.calendar}Перенести</button>}
          {pub?.can.cancel && (confirmCancel
            ? <><button className="btn sm" onClick={() => setConfirmCancel(false)}>Нет</button><button className="btn sm r" disabled={!!busy} onClick={async () => { if (await pubAct(pub.id, "cancel", {}, `${PLATFORM_NAMES[i.platform]}: Публикация отменена`)) setConfirmCancel(false); }}>Да, отменить</button></>
            : <button className="btn sm r" onClick={() => setConfirmCancel(true)}>Отменить</button>)}
          {pub?.can.delete && (confirmDelete
            ? <><button className="btn sm" onClick={() => setConfirmDelete(false)}>Нет</button><button className="btn sm r" disabled={!!busy} onClick={async () => { if (await pubAct(pub.id, "delete", {}, `${PLATFORM_NAMES[i.platform]}: пост удалён`)) setConfirmDelete(false); }}>Да, удалить пост</button></>
            : <button className="btn sm r" onClick={() => setConfirmDelete(true)}>Удалить с Площадки</button>)}
          <span className="sp" />
          {pub?.can.retry && <button className="btn sm p" disabled={!!busy} onClick={() => pubAct(pub.id, "retry", {}, `${PLATFORM_NAMES[i.platform]}: повторяем`)}>{icon.redo}Повторить</button>}
          {pub?.can.connect && <button className="btn sm p" onClick={() => go(`/settings/platforms?p=${encodeURIComponent(PLATFORM_NAMES[i.platform])}`)}>Подключить {PLATFORM_NAMES[i.platform]}</button>}
        </div>
      )}
      {moving && pub && (
        <MoveSheet id={pub.id} onClose={() => setMoving(false)} onMoved={(at) => {
          setMoving(false);
          moved(`${PLATFORM_NAMES[i.platform]}: перенесено на ${fmtTime(at)} — записано в Журнал действий`);
        }} />
      )}
    </div>
  );
}

function FinishChoice({ v, onDone }: { v: VideoFull; onDone: () => void }) {
  const size = v.files[0]?.size ?? 0;
  const [c, setC] = useState<ChoiceState>(() => ({ ...emptyChoice(v.enabledPlatforms, size), comment: v.comment, platforms: v.platforms.length ? v.platforms : emptyChoice(v.enabledPlatforms, size).platforms }));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api(`/videos/${v.id}/choice`, choiceBody(c));
      onDone();
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack">
      <div className="lbl"><i className="o" />Выбор не закончен</div>
      <div className="sub" style={{ marginTop: -8 }}>Черновик сам не уйдёт: отметьте Площадки и время — как в боте.</div>
      <ChoiceForm value={c} onChange={setC} enabled={v.enabledPlatforms} size={size} maxMb={PLATFORM_MAX_MB} />
      <ErrorMsg error={err} />
      <div><button className="btn p" disabled={busy} onClick={save}>Готово</button></div>
    </section>
  );
}

// ---------- Одобрение в карточке (тикет 29): отозвать, снова на Одобрение, тексты по новому файлу, история решений

function ApprovalActions({ v, busy, setBusy, onDone }: { v: VideoFull; busy: string | null; setBusy: (b: string | null) => void; onDone: (msg: string) => void }) {
  const a = v.approval;
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (key: string, path: string, msg: string, body: unknown = {}) => {
    setBusy(key);
    setErr(null);
    try {
      await api(`/videos/${v.id}${path}`, body);
      setConfirm(false);
      onDone(msg);
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setBusy(null);
    }
  };
  const showFile = a.newFile && a.can.rewriteByFile;
  if (!a.can.withdraw && !a.can.resubmit && !showFile) return null;
  return (
    <section className="card ap-acts">
      {v.status === "rework" && a.can.resubmit && (
        <div className="sub">Поправьте тексты ниже или пришлите новый файл ответом на сообщение бота о Доработке — с новым файлом Видео само вернётся на Одобрение.</div>
      )}
      {v.status === "awaiting_approval" && a.can.withdraw && (
        <div className="sub">Видео ждёт Одобрения Админа. До решения можно поправить тексты, заменить файл или отозвать Видео.</div>
      )}
      {showFile && (a.can.keepTexts
        ? <div className="sub">Файл заменён, а тексты написаны по прежнему ({a.staleTexts.map((p) => PLATFORM_NAMES[p]).join(", ")}). Публикации ждут вашего решения: переписать тексты или оставить как есть.</div>
        : <div className="sub">Файл заменён после того, как ИИ написал тексты. Переписать их по новому файлу?</div>)}
      <ErrorMsg error={err} />
      <div className="acts">
        {showFile && <button className="btn ai" disabled={!!busy || v.texts.working} onClick={() => run("byfile", "/texts/by-file", "ИИ переписывает тексты по новому файлу")}>{icon.redo}Переписать тексты по новому файлу</button>}
        {a.can.keepTexts && <button className="btn" disabled={!!busy || v.texts.working} onClick={() => run("keep", "/texts/keep", "Прежние тексты оставлены, Публикации выйдут по плану", { fileVersion: v.files[0]?.version })}>Оставить прежние тексты</button>}
        {a.can.resubmit && <button className="btn p" disabled={!!busy} onClick={() => run("resubmit", "/resubmit", "Видео снова ждёт Одобрения")}>Снова на Одобрение</button>}
        {a.can.withdraw && (confirm
          ? <><button className="btn" onClick={() => setConfirm(false)}>Отмена</button><button className="btn r" disabled={!!busy} onClick={() => run("withdraw", "/withdraw", "Видео отозвано")}>Да, отозвать</button></>
          : <button className="btn r" onClick={() => setConfirm(true)}>Отозвать Видео</button>)}
      </div>
    </section>
  );
}

export function DecisionsCard({ items }: { items: Decision[] }) {
  return (
    <section className="card">
      <div className="lbl"><i className="o" />Решения</div>
      <div className="ap-hist">
        {items.map((d, i) => (
          <div key={i} className={`ap-h ${d.kind}`}>
            <b>{d.label}</b>
            <span className="dim">{d.by} · {fmtTime(d.at)}{d.fileVersion ? ` · файл v${d.fileVersion}` : ""}</span>
            {d.comment && <div className="c">{d.comment}</div>}
          </div>
        ))}
      </div>
    </section>
  );
}

/** Заметка Видео (тикет 46): привязанная — ссылкой; автор Видео или Админ может привязать или отвязать. */
function NoteLink({ v, go, onDone }: { v: VideoFull; go: (to: string) => void; onDone: (linked: boolean) => void }) {
  const n = v.note!;
  const [pick, setPick] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const send = async (noteId: number) => {
    setBusy(true);
    setErr(null);
    try {
      await api(`/videos/${v.id}/note`, { noteId });
      setPick(false);
      onDone(noteId > 0);
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="note">
      <small>Заметка · условия из неё попадут в тексты</small>
      {n.linked ? (
        <>
          <a href={`/ideas/notes/${n.linked.id}`} onClick={(e) => { e.preventDefault(); go(`/ideas/notes/${n.linked!.id}`); }}>{n.linked.text}</a>
          <div className="sub">событие {n.linked.dayLabel} · {n.linked.until}</div>
        </>
      ) : (
        <span className="dim">не привязано</span>
      )}
      {n.canChange && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8, alignItems: "center" }}>
          {pick ? (
            <>
              <select aria-label="Заметка" defaultValue={n.linked?.id ?? 0} disabled={busy} onChange={(e) => void send(Number(e.target.value))}>
                <option value={0}>Без Заметки</option>
                {n.choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
              <button type="button" className="btn sm" onClick={() => setPick(false)}>Отмена</button>
            </>
          ) : (
            <>
              {n.choices.length > 0 && <button type="button" className="btn sm" disabled={busy} onClick={() => setPick(true)}>{n.linked ? "Сменить" : "Привязать"}</button>}
              {n.linked && <button type="button" className="btn sm r" disabled={busy} onClick={() => void send(0)}>Отвязать</button>}
            </>
          )}
        </div>
      )}
      <ErrorMsg error={err} />
    </div>
  );
}
