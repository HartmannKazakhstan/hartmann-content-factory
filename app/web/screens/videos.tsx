// Видео (тикет 27): лента-доска по статусам, архив, карточка Видео — по образцам panel-dark, video-card-dark, mobile-dark.
import { useState, type ReactNode } from "react";
import { fmtDuration, fmtSize, PLATFORM_MAX_MB } from "../../src/domain/intake.ts";
import { LANG_LABEL, PLATFORM_ABBR, PLATFORM_NAMES } from "../../src/domain/settings.ts";
import { PLATFORMS, type Platform } from "../../src/domain/types.ts";
import { icons } from "../icons.tsx";
import { ApiError, ErrorMsg, Link, api, fmtTime, todayLine, useApi, useToast, type Person } from "../lib.tsx";
import { Header } from "./shell.tsx";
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

function Dots({ platforms }: { platforms: Platform[] }) {
  return (
    <div className="dots" aria-label={`Площадки: ${platforms.map((p) => PLATFORM_NAMES[p]).join(", ") || "не выбраны"}`}>
      {PLATFORMS.map((p) => <span key={p} className={platforms.includes(p) ? "wt" : ""} title={`${PLATFORM_NAMES[p]}: ${platforms.includes(p) ? "выбрана" : "—"}`} />)}
    </div>
  );
}

// ---------- главная: доска (компьютер) и список с фильтрами (телефон)

const FILTERS: [string, string, (c: Card) => boolean, keyof Board["counts"]][] = [
  ["all", "Все", () => true, "all"],
  ["waiting", "Ждут", (c) => c.column === "waiting" || c.column === "rework", "waiting"],
  ["live", "Выходят", (c) => c.column === "live", "live"],
  ["errors", "Ошибки", (c) => c.status === "texts_error", "errors"],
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
          {(data?.columns ?? []).map((c) => (
            <div key={c.id} className={`col ${c.id === "waiting" ? "wait" : c.id === "live" ? "live" : ""}`}>
              <h3>{c.title} <span className="num">{c.items.length}</span></h3>
              {c.items.length === 0 && <div className="empty">пусто</div>}
              {c.items.map((v) => (
                <a key={v.id} className="v" href={`/videos/${v.id}`} onClick={(e) => { e.preventDefault(); go(`/videos/${v.id}`); }}>
                  <div className="th" />
                  <div className="tt">{v.title}</div>
                  <div className="mt">{v.author} · {v.when}</div>
                  {c.id === "drafts" || c.id === "done" ? <span className={`pill ${statusTone(v.status)}`}>{v.statusLabel}</span> : null}
                  <Dots platforms={v.platforms} />
                </a>
              ))}
            </div>
          ))}
        </div>
      </section>

      <section className="only-narrow stack" style={{ gap: 10 }}>
        <div className="fchips">
          {FILTERS.map(([id, label, , key]) => (
            <button key={id} type="button" className={`fchip ${filter === id ? "on" : ""}`} onClick={() => setFilter(id)}>
              {label} <em className="num" style={key === "errors" && data?.counts.errors ? { color: "#ff7b7b" } : undefined}>{data?.counts[key] ?? 0}</em>
            </button>
          ))}
        </div>
        {data && all.filter(f[2]).length === 0 && <div className="empty">Пусто. Пришлите Видео боту или нажмите «Загрузить».</div>}
        {all.filter(f[2]).map((v) => (
          <a key={v.id} className="vi" href={`/videos/${v.id}`} onClick={(e) => { e.preventDefault(); go(`/videos/${v.id}`); }}>
            <span className="th" />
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
      <Link to="/" go={go} className="crumb"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6" /></svg>Все Видео</Link>
      <Header title="Архив Видео" sub={me.role === "admin" ? "Все Видео: на доске «Готово» — только последние 7 дней, здесь — всё." : "Ваши Видео за всё время."} />
      <section className="card">
        <form className="filters" onSubmit={(e) => { e.preventDefault(); setQuery(q); }}>
          <input type="search" placeholder="Поиск: название, комментарий…" value={q} onChange={(e) => setQ(e.target.value)} />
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

type FileV = { version: number; name: string; size: number; container: string; codec: string; width: number | null; height: number | null; durationSec: number | null; source: string; addedBy: string; createdAt: string };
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
  can: { replace: boolean; finishChoice: boolean; deleteDraft: boolean };
};

const modeLabel = (v: VideoFull) => (v.authorRole === "admin" ? "Админ — без Одобрения" : v.authorMode === "immediate" ? "Режим «сразу»" : "Режим «после Одобрения»");

function langSummary(v: VideoFull): string {
  const langs = [...new Set(v.platforms.map((p) => v.platformLanguages[p]))];
  if (langs.length === 0) return "—";
  if (langs.length === 1) return LANG_LABEL[langs[0]!] === "Оба" ? "RU + KZ" : langs[0]!.toUpperCase();
  return "по Площадкам";
}

export function VideoScreen({ id, go }: { id: number; go: (to: string) => void }) {
  const { data: v, error, reload } = useApi<VideoFull>(`/videos/${id}`);
  const [toast, show] = useToast();
  const [confirmDel, setConfirmDel] = useState(false);
  if (!v) return <main><Link to="/" go={go} className="crumb">← Все Видео</Link><ErrorMsg error={error} /></main>;
  const file = v.files[0];
  const del = async () => {
    await api(`/videos/${v.id}/delete`, {});
    go("/");
  };
  return (
    <main>
      <Link to="/" go={go} className="crumb"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6" /></svg>Все Видео</Link>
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
        {v.can.replace && <Link to={`/videos/${v.id}/replace`} go={go} className="btn"><svg viewBox="0 0 24 24"><path d="M4 16v4h16v-4M12 4v12M7 9l5-5 5 5" /></svg>Заменить файл</Link>}
      </header>

      <section className="card vtop">
        <div className="video">
          {file ? <video controls playsInline preload="metadata" src={`/api/videos/${v.id}/file?v=${file.version}`} /> : null}
          {file?.durationSec ? <span className="dur num">{fmtDuration(file.durationSec)}</span> : null}
        </div>
        <div style={{ minWidth: 0 }}>
          <div className="lbl"><i />О Видео</div>
          <div className="facts">
            <div className="fact"><small>Автор</small><b>{v.author}</b></div>
            <div className="fact"><small>Выход</small><b className="num">{v.status === "draft" ? "не выбран" : v.time.label}</b></div>
            <div className="fact"><small>Язык</small><b>{langSummary(v)}</b></div>
            <div className="fact"><small>Файл</small><div className="ln"><b>версия {file?.version ?? "—"}</b><span className="num dim">{file ? fmtSize(file.size) : ""}</span></div></div>
          </div>
          <div className="note"><small>Комментарий {v.authorRole === "admin" ? "Админа" : "Оператора"}</small>{v.comment || <span className="dim">без комментария</span>}</div>
          {file && (
            <div className="sub" style={{ marginTop: 12 }}>
              {[file.container, file.codec, file.width && file.height ? `${file.width}×${file.height}` : "", fmtDuration(file.durationSec)].filter(Boolean).join(" · ")}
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
            {v.status === "texts_pending" && " Тексты для каждой Площадки напишет ИИ — это следующая Часть (4 «Тексты»); тогда здесь появятся Публикации."}
          </div>
        </section>
      )}

      <section className="card">
        <div className="lbl"><i />История файла · {v.files.length} {v.files.length === 1 ? "версия" : "версии"}</div>
        <div className="tbl-wrap" style={{ marginTop: 8 }}>
          <table>
            <thead><tr><th>Версия</th><th>Файл</th><th>Размер</th><th className="hide-sm">Видео</th><th>Кто и откуда</th><th>Когда</th></tr></thead>
            <tbody>
              {v.files.map((f, i) => (
                <tr key={f.version}>
                  <td className="num">{f.version} {i === 0 && <span className="tag lime">текущая</span>}</td>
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
