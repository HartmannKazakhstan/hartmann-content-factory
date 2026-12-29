// Календарь выхода (тикет 31) — эталоны prototypes/design/calendar-dark.html (неделя, перенос мышкой)
// и mobile-dark.html, экран 4 (список по дням, «Перенести» шторкой).
import { useEffect, useState, type ReactNode } from "react";
import type { Platform } from "../../src/domain/types.ts";
import { icons } from "../icons.tsx";
import { ApiError, ErrorMsg, Loading, Sheet, api, useApi, useToast, type Person } from "../lib.tsx";
import { Header } from "./shell.tsx";

type Kind = "pl" | "wt" | "ok" | "er";
type Item = { id: number | null; videoId: number | null; title: string; platform: Platform; at: string; day: number; time: string; kind: Kind; label: string; canMove: boolean };
type Free = { platform: Platform; at: string; day: number; time: string };
type Day = { key: string; date: string; weekday: string; today: boolean; past: boolean };
type Week = {
  week: string; prevWeek: string; nextWeek: string;
  days: Day[];
  platforms: { id: Platform; short: string; name: string; slots: string[] }[];
  items: Item[];
  free: Free[];
  stats: { scheduled: number; awaiting: number; freeSlots: number; totalSlots: number; publishedToday: number };
};
type MoveOpts = { id: number; videoId: number; title: string; platform: Platform; platformName: string; at: string; canMove: boolean; slots: { at: string; date: string; time: string; key: string }[] };

const TZ = "Asia/Almaty";
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const WD = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

/** «ГГГГ-ММ-ДД» сегодняшнего дня в Казахстане (и через `plusDays`). */
const kzKey = (plusDays = 0) => new Date(Date.now() + plusDays * 86_400_000).toLocaleDateString("sv-SE", { timeZone: TZ });
const dm = (key: string) => `${key.slice(8)}.${key.slice(5, 7)}`;

function weekLabel(days: Day[]): string {
  const a = days[0]!.key, b = days[6]!.key;
  const da = Number(a.slice(8)), db = Number(b.slice(8));
  const ma = MONTHS[Number(a.slice(5, 7)) - 1]!, mb = MONTHS[Number(b.slice(5, 7)) - 1]!;
  return ma === mb ? `${da} – ${db} ${mb}` : `${da} ${ma} – ${db} ${mb}`;
}

/** «Сегодня», «Завтра» или «Ср 23.12». */
export function dayName(key: string): string {
  if (key === kzKey()) return "Сегодня";
  if (key === kzKey(1)) return "Завтра";
  return `${WD[new Date(`${key}T12:00:00Z`).getUTCDay()]} ${dm(key)}`;
}

const nPubs = (n: number) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? "Публикация" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "Публикации" : "Публикаций"}`;

export function CalendarScreen({ me, go }: { me: Person; go: (to: string) => void }) {
  const [week, setWeek] = useState<string | null>(null);
  const { data: w, error, reload } = useApi<Week>(`/calendar${week ? `?week=${week}` : ""}`);
  const [drag, setDrag] = useState<Item | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [moving, setMoving] = useState<number | null>(null);
  const [filter, setFilter] = useState<Platform | "">("");
  const [err, setErr] = useState<string | null>(null);
  const [toast, show] = useToast();

  // Публикации выходят сами — освежаем раз в минуту.
  useEffect(() => {
    const h = setInterval(reload, 60_000);
    return () => clearInterval(h);
  }, [reload]);

  const moved = (at: string) => {
    const key = new Date(at).toLocaleDateString("sv-SE", { timeZone: TZ });
    const time = new Date(at).toLocaleTimeString("ru-RU", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
    show(`Перенесено на ${dayName(key)} · ${time} — записано в Журнал действий`);
    reload();
  };

  const drop = async (f: Free) => {
    const it = drag;
    setDrag(null);
    setOver(null);
    if (!it?.id || it.platform !== f.platform) return;
    setErr(null);
    try {
      await api(`/publications/${it.id}/move`, { at: f.at });
      moved(f.at);
    } catch (e) {
      setErr((e as ApiError).message);
      reload();
    }
  };

  const open = (i: Item) => {
    if (i.canMove && i.id) setMoving(i.id);
    else if (i.videoId) go(i.id === null && me.role === "admin" ? `/approval/${i.videoId}` : `/videos/${i.videoId}`);
  };

  if (!w) return <main><Header title="Календарь выхода" /><ErrorMsg error={error} /></main>;

  const cellOf = (p: Platform, d: number) => {
    const list: ({ t: "i"; i: Item } | { t: "f"; f: Free })[] = [
      ...w.items.filter((i) => i.platform === p && i.day === d).map((i) => ({ t: "i" as const, i })),
      ...w.free.filter((f) => f.platform === p && f.day === d).map((f) => ({ t: "f" as const, f })),
    ];
    return list.sort((a, b) => (a.t === "i" ? a.i.at : a.f.at).localeCompare(b.t === "i" ? b.i.at : b.f.at));
  };
  const ev = (i: Item) => (
    <div
      key={`${i.id ?? "w"}-${i.videoId}-${i.platform}-${i.at}`}
      className={`ev ${i.kind}${i.canMove ? " mv" : ""}${drag && drag === i ? " drag" : ""}${i.videoId ? " link" : ""}`}
      draggable={i.canMove}
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", String(i.id)); e.dataTransfer.effectAllowed = "move"; setDrag(i); }}
      onDragEnd={() => { setDrag(null); setOver(null); }}
      onClick={() => open(i)}
      tabIndex={i.videoId ? 0 : undefined}
      role={i.videoId ? "button" : undefined}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(i); } }}
      title={i.canMove ? "Перетащите в свободный Слот или нажмите, чтобы выбрать время" : undefined}
    >
      <div className="tm num"><span>{i.time}</span><span>{i.label}</span></div>
      <div className="tt">{i.title}</div>
    </div>
  );
  const fslot = (f: Free) => {
    const k = `${f.platform}|${f.at}`;
    const ok = !!drag && drag.platform === f.platform;
    return (
      <div
        key={k}
        className={`fslot${over === k ? " over" : ""}`}
        onDragOver={(e) => { if (ok) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (over !== k) setOver(k); } }}
        onDragLeave={() => over === k && setOver(null)}
        onDrop={(e) => { e.preventDefault(); void drop(f); }}
      >
        <span className="num">{f.time}</span>свободно
      </div>
    );
  };

  // телефон: список по дням (прошедшие дни не показываем)
  const shown = w.platforms.filter((p) => !filter || p.id === filter);
  const listDays = w.days.map((d, n) => ({ d, n })).filter(({ d }) => !d.past);

  return (
    <main className="calendar">
      <Header title="Календарь выхода" sub="Перетащите Публикацию в свободный Слот, чтобы перенести её">
        <div className="wk">
          <button className="btn ic" aria-label="Прошлая неделя" onClick={() => setWeek(w.prevWeek)}>{chev("l")}</button>
          <span className="week num">{weekLabel(w.days)}</span>
          <button className="btn ic" aria-label="Следующая неделя" onClick={() => setWeek(w.nextWeek)}>{chev("r")}</button>
          <button className="btn" onClick={() => setWeek(null)}>Сегодня</button>
        </div>
      </Header>

      <section className="card cal-stats">
        <div className="cst"><small>Запланировано</small><b className="num" style={{ color: "var(--lime)" }}>{w.stats.scheduled}</b><span>на этой неделе</span></div>
        <div className="cst"><small>Ждут Одобрения</small><b className="num" style={{ color: "var(--orange2)" }}>{w.stats.awaiting}</b><span>займут Слот после «Одобрить»</span></div>
        <div className="cst"><small>Свободные Слоты</small><b className="num">{w.stats.freeSlots}</b><span>из {w.stats.totalSlots} на неделе</span></div>
        <div className="cst"><small>Вышло</small><b className="num">{w.stats.publishedToday}</b><span>сегодня</span></div>
      </section>

      <ErrorMsg error={err} />

      <section className="card desk-only">
        <div className="lbl"><i />Неделя по Площадкам</div>
        {w.platforms.length === 0
          ? <div className="empty" style={{ marginTop: 20 }}>Нет включённых Площадок — включите их в Настройках</div>
          : (
            <div className="cal">
              <div className="hd corner"><small>Площадка</small></div>
              {w.days.map((d) => (
                <div key={d.key} className={`hd${d.today ? " today" : ""}`}><small>{d.today ? "Сегодня · " : ""}{d.weekday}</small><b className="num">{d.date}</b></div>
              ))}
              {w.platforms.map((p) => (
                <Row key={p.id} p={p} days={w.days} cell={(n) => cellOf(p.id, n).map((x) => (x.t === "i" ? ev(x.i) : fslot(x.f)))} />
              ))}
            </div>
          )}
        <div className="cal-legend">
          <span><i style={{ background: "rgba(212,245,60,.25)", border: "1px solid rgba(212,245,60,.5)" }} />Запланирована</span>
          <span><i style={{ background: "rgba(255,122,26,.2)", border: "1px solid rgba(255,122,26,.5)" }} />Ждёт Одобрения или подключения</span>
          <span><i style={{ background: "var(--panel2)", border: "1px solid var(--line2)" }} />Вышла</span>
          <span><i style={{ background: "rgba(255,77,77,.2)", border: "1px solid rgba(255,77,77,.5)" }} />Ошибка</span>
          <span><i style={{ border: "1px dashed var(--field-line)" }} />Свободный Слот</span>
        </div>
      </section>

      <section className="cal-list mobile-only">
        <div className="cal-filter">
          <select value={filter} onChange={(e) => setFilter(e.target.value as Platform | "")} aria-label="Площадка">
            <option value="">Все Площадки</option>
            {w.platforms.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        {listDays.length === 0 && <div className="empty">Эта неделя прошла</div>}
        {listDays.map(({ d, n }) => {
          const rows = shown.flatMap((p) => cellOf(p.id, n)).sort((a, b) => (a.t === "i" ? a.i.at : a.f.at).localeCompare(b.t === "i" ? b.i.at : b.f.at));
          const count = rows.filter((r) => r.t === "i").length;
          return (
            <div key={d.key} className="cday">
              <div className="day">{d.today ? "Сегодня" : dayName(d.key) === "Завтра" ? "Завтра" : d.weekday}, {d.date}<em className="num">{count ? nPubs(count) : "пусто"}</em></div>
              {rows.length === 0 && <div className="ci free"><div className="k">Слотов нет</div></div>}
              {rows.map((r) => r.t === "f"
                ? <div key={`f-${r.f.platform}-${r.f.at}`} className="ci free"><span className="t num">{r.f.time}</span><div className="k">свободный слот · {w.platforms.find((p) => p.id === r.f.platform)?.name}</div></div>
                : (
                  <div key={`i-${r.i.id ?? "w"}-${r.i.videoId}-${r.i.platform}-${r.i.at}`} className={`ci ${r.i.kind}`}>
                    <span className="t num">{r.i.time}</span>
                    <div className="k" role={r.i.videoId ? "link" : undefined} tabIndex={r.i.videoId ? 0 : undefined} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.click(); }} onClick={() => r.i.videoId && go(r.i.id === null && me.role === "admin" ? `/approval/${r.i.videoId}` : `/videos/${r.i.videoId}`)}>
                      <b>{r.i.title}</b>
                      <small>{w.platforms.find((p) => p.id === r.i.platform)?.name}{r.i.label ? ` · ${r.i.label}` : ""}</small>
                    </div>
                    {r.i.canMove && r.i.id && <button className="btn sm" onClick={() => setMoving(r.i.id)}>Перенести</button>}
                  </div>
                ))}
            </div>
          );
        })}
      </section>

      {moving && <MoveSheet id={moving} onClose={() => setMoving(null)} onMoved={(at) => { setMoving(null); moved(at); }} go={go} />}
      {toast}
    </main>
  );
}

function Row({ p, days, cell }: { p: Week["platforms"][number]; days: Day[]; cell: (n: number) => ReactNode[] }) {
  return (
    <>
      <div className="pf"><span className="ico">{p.short}</span><div><b>{p.name}</b><span className="num">{p.slots.length ? p.slots.join(" · ") : "без Слотов — сразу"}</span></div></div>
      {days.map((d, n) => <div key={d.key} className={`cell${d.today ? " today" : ""}${d.past ? " past" : ""}`}>{cell(n)}</div>)}
    </>
  );
}

const chev = (dir: "l" | "r") => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d={dir === "l" ? "M15 6l-6 6 6 6" : "M9 6l6 6-6 6"} /></svg>
);

/** Шторка «Перенести»: свободные Слоты той же Площадки или своё время. Ничего не выпускает сразу. */
export function MoveSheet({ id, onClose, onMoved, go }: { id: number; onClose: () => void; onMoved: (at: string) => void; go?: (to: string) => void }) {
  const [o, setO] = useState<MoveOpts | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [custom, setCustom] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<MoveOpts>(`/publications/${id}/move`).then(setO).catch((e: ApiError) => setErr(e.message));
  }, [id]);

  const target = custom ? new Date(`${custom}:00+05:00`).toISOString() : pick;
  const submit = async () => {
    if (!target) return;
    setBusy(true);
    setErr(null);
    try {
      await api(`/publications/${id}/move`, { at: target });
      onMoved(target);
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  const nowLocal = new Date(Date.now() + 2 * 60_000).toLocaleString("sv-SE", { timeZone: TZ }).slice(0, 16).replace(" ", "T");
  const cur = o ? new Date(o.at) : null;

  return (
    <Sheet label="Перенести Публикацию" className="move" onClose={onClose}>
        {!o && !err && <Loading lines={3} />}
        {o && (
          <>
            <h3>Перенести «{o.title}» · {o.platformName}</h3>
            <div className="small" style={{ color: "var(--dim)", marginBottom: 8 }}>
              Сейчас: {cur && `${dayName(cur.toLocaleDateString("sv-SE", { timeZone: TZ }))} ${cur.toLocaleTimeString("ru-RU", { timeZone: TZ, hour: "2-digit", minute: "2-digit" })}`}
              {go && <> · <a href={`/videos/${o.videoId}`} onClick={(e) => { e.preventDefault(); onClose(); go(`/videos/${o.videoId}`); }}>карточка Видео</a></>}
            </div>
            <div className="mslots">
              {o.slots.length === 0 && <div className="empty">Свободных Слотов на 2 недели нет — выберите своё время ниже</div>}
              {o.slots.map((s) => (
                <button key={s.at} type="button" aria-pressed={!custom && pick === s.at} className={`mslot${!custom && pick === s.at ? " on" : ""}`} onClick={() => { setCustom(""); setPick(s.at); }}>
                  <span>{dayName(s.key)}</span><span className="num">{s.time}{!custom && pick === s.at && <> {icons.check}</>}</span>
                </button>
              ))}
            </div>
            <label className="mcustom">
              <span>Другое время</span>
              <input type="datetime-local" value={custom} min={nowLocal} onChange={(e) => setCustom(e.target.value)} />
            </label>
          </>
        )}
        <ErrorMsg error={err} />
        <div className="mbtns">
          <button className="btn" onClick={onClose}>Отмена</button>
          <button className="btn p" disabled={!target || busy || !o?.canMove} onClick={submit}>{icons.calendar}Перенести</button>
        </div>
    </Sheet>
  );
}
