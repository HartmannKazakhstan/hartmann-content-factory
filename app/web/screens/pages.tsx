// Видео (пока пустая доска), заготовки будущих разделов, «Мои входы», Журнал действий.
import { useState } from "react";
import { ErrorMsg, api, fmtTime, todayLine, useApi, useToast, type Person } from "../lib.tsx";
import { MyNotify } from "./settings.tsx";
import { Header } from "./shell.tsx";

export function Home({ me }: { me: Person }) {
  const cols = [
    ["Черновики и тексты", ""],
    ["Ждут Одобрения", "wait"],
    ["На Доработке", ""],
    ["Выходят", "live"],
    ["Готово · 7 дней", ""],
  ];
  return (
    <main>
      <Header title={me.role === "admin" ? "Контент-завод" : "Мои Видео"} sub={`Hartmann Kazakhstan · ${todayLine()}`}>
        <button className="btn p" disabled title="Загрузка Видео — Часть 3">+ Загрузить Видео</button>
      </Header>
      <section className="card">
        <div className="lbl"><i />Видео</div>
        <div className="board">
          {cols.map(([t, c]) => (
            <div key={t} className={`col ${c}`}>
              <h3>{t} <span className="num">0</span></h3>
              <div className="empty">пусто</div>
            </div>
          ))}
        </div>
        <div className="sub" style={{ marginTop: 16 }}>Приём Видео от бота и из панели появится в Части 3.</div>
      </section>
      {me.role === "admin" && <ServerStatus />}
    </main>
  );
}

// ---------- «Сервер»: последняя проверка мониторинга (тикет 24)

type Monitor = {
  enabled: boolean;
  lastCheckAt: string | null;
  checks: { id: string; label: string; ok: boolean; detail: string; since: string; checkedAt: string }[];
};

function ServerStatus() {
  const { data, error } = useApi<Monitor>("/monitor");
  if (!data) return error ? <section className="card" style={{ marginTop: 16 }}><ErrorMsg error={error} /></section> : null;
  const bad = data.checks.filter((c) => !c.ok);
  const head = !data.enabled
    ? "Мониторинг выключен (работает только на сервере)"
    : data.lastCheckAt
      ? `Последняя проверка ${fmtTime(data.lastCheckAt)} · ${bad.length ? `сбоев: ${bad.length}` : "всё в порядке"}`
      : "Первая проверка — через минуту после запуска работника";
  return (
    <section className="card" style={{ marginTop: 16 }}>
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

const SOON: Record<string, [string, string]> = {
  "/approval": ["Одобрение", "Часть 5 «Одобрение и Режим»"],
  "/calendar": ["Календарь выхода", "Часть 7 «Слоты и Календарь»"],
  "/reports": ["Отчёты", "этап «аналитика»"],
  "/ideas": ["Подборки", "этап «идеи»"],
};

export function Soon({ path }: { path: string }) {
  const [title, when] = SOON[Object.keys(SOON).find((k) => path.startsWith(k)) ?? ""] ?? ["Раздел", "следующих Частях"];
  return (
    <main>
      <Header title={title} />
      <section className="card">
        <div className="lbl"><i className="g" />Скоро</div>
        <div className="sub" style={{ marginTop: 12 }}>Раздел появится в {when}.</div>
      </section>
    </main>
  );
}

// ---------- Уведомления: список — Часть 8; галочки «дублировать в Telegram» — уже здесь (Оператору Настройки закрыты)

export function Notifications() {
  return (
    <main>
      <Header title="Уведомления" />
      <section className="card">
        <div className="lbl"><i className="g" />Скоро</div>
        <div className="sub" style={{ marginTop: 12 }}>Список Уведомлений в панели появится в Части 8 «Уведомления».</div>
      </section>
      <MyNotify />
    </main>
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
