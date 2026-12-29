// Блок «Сервер», «Мои входы», Журнал действий.
import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react";
import { icons } from "../icons.tsx";
import { ApiError, ErrorMsg, Loading, api, fmtTime, useApi, useToast, type Person } from "../lib.tsx";
import { Toggle } from "./settings.tsx";
import { Header } from "./shell.tsx";

// ---------- «Сервер»: последняя проверка мониторинга (тикет 24)

type Monitor = {
  enabled: boolean;
  lastCheckAt: string | null;
  checks: { id: string; label: string; ok: boolean; detail: string; since: string; checkedAt: string }[];
};

export function ServerStatus() {
  const { data, error } = useApi<Monitor>("/monitor");
  if (!data) return error ? <section className="card"><ErrorMsg error={error} /></section> : null;
  const bad = data.checks.filter((c) => !c.ok);
  const head = !data.enabled
    ? "Мониторинг выключен (работает только на сервере)"
    : data.lastCheckAt
      ? `Последняя проверка ${fmtTime(data.lastCheckAt)} · ${bad.length ? `сбоев: ${bad.length}` : "всё в порядке"}`
      : "Первая проверка — через минуту после запуска работника";
  return (
    <section className="card">
      <div className="lbl"><i className={bad.length ? "r" : ""} />Сервер</div>
      <div className="sub" style={{ marginTop: 8 }}>{head}. Проверка раз в 5 минут; при сбое и восстановлении — Уведомление Админам в Telegram.</div>
      {data.checks.length > 0 && (
        <table style={{ marginTop: 12 }}>
          <tbody>
            {data.checks.map((c) => (
              <tr key={c.id}>
                <td>{c.label}</td>
                <td><span className={`st ${c.ok ? "ok" : "er"}`}>{c.detail}</span></td>
                <td className="dim">{c.ok ? "" : `с ${fmtTime(c.since)}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** Адреса нет или он только для Админа. */
export function NoPage() {
  return (
    <main>
      <Header title="Здесь ничего нет" />
      <section className="card"><div className="sub" style={{ marginTop: 0 }}>Такого раздела нет, или его видят только Админы.</div></section>
    </main>
  );
}

// ---------- Уведомления (тикет 32, образец notifications-dark.html): лента по дням, фильтры, «Прочитать все»,
// кнопки действий под текстом; справа — галочки «Присылать в Telegram» (у каждого свои).

type NoteAction = { label: string; to?: string; call?: string; tone?: "p" | "w" };
type Note = {
  id: number; kind: string; tone: "w" | "r" | "g" | "b" | "d"; title: string; body: string; at: string;
  unread: boolean; need: boolean; telegram: boolean; authorToo: boolean; actions: NoteAction[];
};
type NoteList = { items: Note[]; more: boolean; unread: number; botUsername: string | null };
type NoteFilter = "all" | "unread" | "need";

const NOTE_ICON: Record<string, ReactNode> = {
  clock: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>,
  error: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5M12 16h.01" /><circle cx="12" cy="12" r="9" /></svg>,
  warn: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 9v4M12 17h.01M10.3 3.9L2 18a2 2 0 001.7 3h16.6a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" /></svg>,
  done: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>,
  lock: <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 018 0v4" /></svg>,
  text: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10" /></svg>,
  plug: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 01-12 0zM12 18v4" /></svg>,
  server: <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="1" /><rect x="3" y="13" width="18" height="7" rx="1" /><path d="M7 7.5h.01M7 16.5h.01" /></svg>,
  x: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M9 9l6 6M15 9l-6 6" /></svg>,
};

function noteIcon(kind: string): ReactNode {
  if (kind === "approval_waiting" || kind === "draft_reminder") return NOTE_ICON.clock;
  if (kind === "publish_error" || kind === "texts_error") return NOTE_ICON.error;
  if (kind === "platform_expiring" || kind === "platform_expired" || kind === "rework") return NOTE_ICON.warn;
  if (kind === "platform_connected") return NOTE_ICON.plug;
  if (kind.startsWith("monitor")) return NOTE_ICON.server;
  if (kind.startsWith("login")) return NOTE_ICON.lock;
  if (kind === "rejected") return NOTE_ICON.x;
  if (kind === "report_ready") return icons.reports;
  if (kind === "ideas_ready" || kind === "ideas_error") return icons.ideas;
  if (kind === "texts_ready") return NOTE_ICON.text;
  return NOTE_ICON.done;
}

const TZ = "Asia/Almaty";
const dayKey = (d: Date) => d.toLocaleDateString("ru-RU", { timeZone: TZ });
function dayTitle(isoStr: string): string {
  const d = new Date(isoStr);
  const now = new Date();
  if (dayKey(d) === dayKey(now)) return "Сегодня";
  if (dayKey(d) === dayKey(new Date(now.getTime() - 86400_000))) return "Вчера";
  return d.toLocaleDateString("ru-RU", { timeZone: TZ, day: "numeric", month: "long", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
const clock = (isoStr: string) => new Date(isoStr).toLocaleTimeString("ru-RU", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });

/** Ссылки в тексте (на пост Площадки) — кликабельные. */
function Linked({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/\S+)/g);
  return <>{parts.map((p, i) => (i % 2 ? <a key={i} href={p} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{p}</a> : p))}</>;
}

export function Notifications({ me, go, onChanged }: { me: Person; go: (to: string) => void; onChanged: () => void }) {
  const [filter, setFilter] = useState<NoteFilter>("all");
  const [data, setData] = useState<NoteList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, show] = useToast();

  const load = useCallback(async (f: NoteFilter, before?: number) => {
    try {
      const r = await api<NoteList>(`/notifications?filter=${f}${before ? `&before=${before}` : ""}`);
      setData((d) => (before && d ? { ...r, items: [...d.items, ...r.items] } : r));
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) location.assign("/login");
      setError(e instanceof ApiError ? e.message : "Сервер не отвечает");
    }
  }, []);
  useEffect(() => { void load(filter); }, [load, filter]);
  // Новые Уведомления появляются сами: раз в минуту, пока экран открыт.
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) void load(filter); }, 60_000);
    return () => clearInterval(t);
  }, [load, filter]);

  const setRead = async (n: Note) => {
    if (!n.unread) return;
    setData((d) => d && { ...d, unread: Math.max(0, d.unread - 1), items: d.items.map((x) => (x.id === n.id ? { ...x, unread: false } : x)) });
    await api(`/notifications/${n.id}/read`, {}).catch(() => {});
    onChanged();
  };
  const readAll = async () => {
    setBusy("all");
    try {
      await api("/notifications/read-all", {});
      setData((d) => d && { ...d, unread: 0, items: d.items.map((x) => ({ ...x, unread: false })) });
      onChanged();
      show("Все Уведомления прочитаны");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Сервер не отвечает");
    } finally {
      setBusy(null);
    }
  };
  const act = async (n: Note, a: NoteAction) => {
    void setRead(n);
    if (a.to) return go(a.to);
    if (!a.call) return;
    setBusy(`${n.id}:${a.label}`);
    try {
      await api(a.call, {});
      show(n.kind === "texts_error" ? "Повторяем — ИИ снова пишет тексты" : "Повторяем Публикацию");
      await load(filter);
    } catch (e) {
      show(e instanceof ApiError ? e.message : "Сервер не отвечает");
    } finally {
      setBusy(null);
    }
  };

  const items = data?.items ?? [];
  let lastDay = "";
  const empty = filter === "unread" ? "Непрочитанных нет." : filter === "need" ? "Всё сделано — действий не ждёт ничего." : "Уведомлений пока нет.";
  return (
    <main>
      <Header title="Уведомления" sub="В панели — все события. В Telegram — только отмеченные справа.">
        <div className="seg">
          {([["all", "Все"], ["unread", "Непрочитанные"], ["need", "Нужно действие"]] as [NoteFilter, string][]).map(([v, label]) => (
            <button key={v} type="button" aria-pressed={v === filter} className={v === filter ? "on" : ""} onClick={() => setFilter(v)}>
              {label}
              {v === "unread" && <em className="num">{data?.unread ?? 0}</em>}
            </button>
          ))}
        </div>
        <button className="btn gh" disabled={!data?.unread || busy === "all"} onClick={readAll}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12l5 5L18 6M12 17l10-11" /></svg>Прочитать все
        </button>
      </Header>

      <div className="nt-layout">
        <section className="card nt-list">
          <ErrorMsg error={error} />
          {!data && !error && <Loading lines={6} />}
          {data && items.length === 0 && <div className="dim">{empty}</div>}
          {items.map((n) => {
            const day = dayTitle(n.at);
            const head = day !== lastDay ? <div className="nt-day">{day}</div> : null;
            lastDay = day;
            return (
              <Fragment key={n.id}>
                {head}
                <div className={`nt${n.unread ? " unread" : ""}`} onClick={() => setRead(n)}>
                  <span className={`nt-ic ${n.tone}`}>{noteIcon(n.kind)}</span>
                  <div className="k">
                    <b>{n.title}</b>
                    {n.body && <p><Linked text={n.body} /></p>}
                    {(n.telegram || n.authorToo) && (
                      <div className="meta">
                        {n.telegram && <span className="tgm"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 4L3 11l6 2 2 6 3-4 5 4z" /></svg>отправлено в Telegram</span>}
                        {n.authorToo && <span>· автору тоже</span>}
                      </div>
                    )}
                    {n.actions.length > 0 && (
                      <div className="act">
                        {n.actions.map((a) => (
                          <button key={a.label} className={`btn sm${a.tone === "p" ? " p" : a.tone === "w" ? " w" : ""}`} disabled={busy === `${n.id}:${a.label}`}
                            onClick={(e) => { e.stopPropagation(); void act(n, a); }}>
                            {a.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <time className="num" dateTime={n.at} title={fmtTime(n.at)}>{clock(n.at)}</time>
                  {n.unread && <button type="button" className="nt-read" title="Отметить прочитанным" aria-label={`Отметить прочитанным: ${n.title}`} />}
                </div>
              </Fragment>
            );
          })}
          {data?.more && (
            <button className="btn sm gh nt-more" onClick={() => load(filter, items[items.length - 1]?.id)}>Показать ещё</button>
          )}
        </section>
        <TelegramSide me={me} botUsername={data?.botUsername ?? null} />
      </div>
      {toast}
    </main>
  );
}

type NotifyView = { telegramLinked: boolean; events: { id: string; label: string; hint: string; telegram: boolean }[] };

/** «Присылать в Telegram»: те же галочки, что в Настройках → «Мои уведомления». */
function TelegramSide({ me, botUsername }: { me: Person; botUsername: string | null }) {
  const { data, error, reload } = useApi<NotifyView>("/me/notify");
  const [err, setErr] = useState<string | null>(null);
  const toggle = async (id: string, on: boolean) => {
    setErr(null);
    try {
      await api("/me/notify", { prefs: { [id]: on } });
      reload();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Сервер не отвечает");
    }
  };
  const linked = data?.telegramLinked;
  return (
    <aside className="card nt-side">
      <div className="lbl"><i />Присылать в Telegram</div>
      {data && (
        <div className={`nt-bot${linked ? "" : " off"}`}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 4L3 11l6 2 2 6 3-4 5 4z" /></svg>
          <div>
            <b>{linked ? "Бот подключён" : "Telegram не привязан"}</b>
            <small>{linked ? `${botUsername ? `@${botUsername} · ` : ""}личный чат` : "сообщения бота приходить не будут"}</small>
          </div>
        </div>
      )}
      <ErrorMsg error={err ?? error} />
      <div style={{ marginTop: 12 }}>
        {data?.events.map((e) => (
          <div className="nt-row" key={e.id}>
            <span>{e.label}</span>
            <Toggle label={`${e.label}: Telegram`} on={e.telegram} onChange={(on) => toggle(e.id, on)} />
          </div>
        ))}
      </div>
      <div className="nt-foot">
        У каждого человека свои галочки.{me.role === "operator" ? " Вы видите только события своих Видео." : " Операторы видят только события своих Видео."}
      </div>
    </aside>
  );
}

// ---------- «Мои входы»

type Sess = { id: number; device: string; ip: string; createdAt: string; lastSeenAt: string; current: boolean };

export function Sessions() {
  const { data, error, reload } = useApi<Sess[]>("/sessions");
  const [toast, show] = useToast();
  const [confirm, setConfirm] = useState(false);
  const endOne = async (s: Sess) => {
    const r = await api(`/sessions/${s.id}/end`, {});
    if (r.self) location.assign("/login");
    else {
      show(`Вход завершён: ${s.device}`);
      reload();
    }
  };
  return (
    <main>
      <Header title="Мои входы" sub="Где сейчас открыта панель под вашим логином. Вход живёт 30 дней с последнего захода.">
        {confirm ? (
          <>
            <button className="btn" onClick={() => setConfirm(false)}>Отмена</button>
            <button className="btn r" onClick={async () => { await api("/sessions/end-all", {}); location.assign("/login"); }}>
              Да, выйти везде
            </button>
          </>
        ) : (
          <button className="btn o" onClick={() => setConfirm(true)}>Выйти на всех устройствах</button>
        )}
      </Header>
      <ErrorMsg error={error} />
      <section className="card">
        <div className="lbl"><i />Открытые входы · {data?.length ?? "…"}</div>
        <div style={{ marginTop: 8 }}>
          {data?.map((s) => (
            <div className="person" key={s.id}>
              <div className="who" style={{ flexBasis: 260 }}>
                <div>
                  <b>{s.device}</b> {s.current && <span className="tag lime">это устройство</span>}
                  <div className="sub" style={{ marginTop: 2 }}>
                    IP {s.ip} · вошли {fmtTime(s.createdAt)} · последний заход {fmtTime(s.lastSeenAt)}
                  </div>
                </div>
              </div>
              <div className="acts">
                <button className="btn sm r" onClick={() => endOne(s)}>{s.current ? "Выйти" : "Завершить"}</button>
              </div>
            </div>
          ))}
        </div>
      </section>
      {toast}
    </main>
  );
}

// ---------- Журнал действий

type Entry = { id: number; at: string; actorName: string; action: string; summary: string; ip: string };

export function Journal() {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const { data, error } = useApi<Entry[]>(`/journal${query ? `?q=${encodeURIComponent(query)}` : ""}`);
  const [more, setMore] = useState<Entry[]>([]);
  const rows = [...(data ?? []), ...more];
  const loadMore = async () => {
    const last = rows.at(-1);
    if (!last) return;
    const next = await api<Entry[]>(`/journal?before=${last.id}${query ? `&q=${encodeURIComponent(query)}` : ""}`);
    setMore((m) => [...m, ...next]);
  };
  return (
    <main>
      <Header title="Журнал действий" sub="Кто и что делал в панели. Видят только Админы, записи хранятся 1 год.">
        <form style={{ display: "flex", gap: 8, minWidth: 0, flex: "1 1 260px", maxWidth: 360 }} onSubmit={(e) => { e.preventDefault(); setMore([]); setQuery(q); }}>
          <input type="search" placeholder="Поиск: имя, действие…" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn">Найти</button>
        </form>
      </Header>
      <ErrorMsg error={error} />
      <section className="card">
        <div className="tbl-wrap">
          <table>
            <thead><tr><th>Когда</th><th>Кто</th><th>Что</th></tr></thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id}>
                  <td className="dim num" style={{ whiteSpace: "nowrap" }}>{fmtTime(e.at)}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{e.actorName}</td>
                  <td>{e.summary}</td>
                </tr>
              ))}
              {data && rows.length === 0 && <tr><td colSpan={3} className="dim">Ничего не найдено</td></tr>}
            </tbody>
          </table>
        </div>
        {rows.length >= 100 && rows.length % 100 === 0 && (
          <button className="btn" style={{ marginTop: 16 }} onClick={loadMore}>Показать ещё</button>
        )}
      </section>
    </main>
  );
}
