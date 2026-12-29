// Раздел «Отчёты» (тикет 38), только Админы: День / Неделя / Месяц, любой период, архив — по образцу reports-dark.html.
// Чего Площадка не отдала — «—», не ноль. Просмотр ИИ не вызывает: показываются готовые разборы.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { fmtDay, plural } from "../../src/domain/notes.ts";
import { MEDIAN_MIN, fmtNum, fmtPct, fmtRatio, periodLabel, previousPeriod, reportPath, type Cell, type PlatformRow, type ReportKind, type Review } from "../../src/domain/report.ts";
import { PLATFORM_ABBR, PLATFORM_NAMES } from "../../src/domain/settings.ts";
import type { ArchiveItem, DayPoint, PostNumbers, ReportView } from "../../src/services/reports.ts";
import { icons } from "../icons.tsx";
import { ApiError, ErrorMsg, Link, Loading, Seg, Thumb, api, fmtTime } from "../lib.tsx";
import { Header } from "./shell.tsx";

type Go = (to: string) => void;
type Num = number | null;
const KINDS: [ReportKind, string][] = [["daily", "День"], ["weekly", "Неделя"], ["monthly", "Месяц"]];
const KIND_LABEL = Object.fromEntries(KINDS) as Record<ReportKind, string>;
const PREV_WORD: Record<ReportKind, string> = { daily: "к дню раньше", weekly: "к прошлой неделе", monthly: "к прошлому месяцу" };

/** «/reports/weekly/2026-12-21» → вид и начало периода; без них — последний дневной. */
function parsePath(path: string): { kind: ReportKind; from: string | null } {
  const m = /^\/reports\/(daily|weekly|monthly)(?:\/(\d{4}-\d{2}-\d{2}))?\/?$/.exec(path);
  return { kind: (m?.[1] as ReportKind) ?? "daily", from: m?.[2] ?? null };
}

export function ReportsScreen({ path, go }: { path: string; go: Go }) {
  const { kind, from } = parsePath(path);
  const [d, setD] = useState<ReportView | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // Быстрые ◀ ◀ ◀: ответ на прежний запрос не должен перебить последний.
    let live = true;
    setBusy(true);
    api<ReportView>(`/reports?kind=${kind}${from ? `&from=${from}` : ""}`)
      .then((r) => { if (live) { setD(r); setError(null); } })
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 401) location.assign("/login");
        setD(null);
        setError(e instanceof ApiError ? e.message : "Сервер не отвечает");
      })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [kind, from]);

  const label = d && periodLabel(d.kind, d, d.today);
  const step = (to: string | null | undefined, aria: string, icon: string) => (
    <button className="btn ic" aria-label={aria} disabled={!to} onClick={() => to && go(reportPath(kind, to))}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon} /></svg>
    </button>
  );
  return (
    <main className="reports">
      <Header title="Отчёты" sub={d ? `${d.issuedAt ? `Вышел ${fmtTime(d.issuedAt)}` : d.running ? "Период ещё идёт" : "Посчитан сейчас, выпуска не было"} · сравнение: ${periodLabel(d.kind, previousPeriod(d.kind, d), d.today)}` : undefined}>
        <Seg value={kind} options={KINDS} onChange={(k) => go(`/reports/${k}`)} />
        <div className="rp-nav">
          {step(d?.nav.prev, "Раньше", "M15 6l-6 6 6 6")}
          <span className="period num" aria-live="polite">{label ?? "…"}</span>
          {step(d?.nav.next, "Позже", "M9 6l6 6-6 6")}
        </div>
      </Header>
      <ErrorMsg error={error} />
      {!d && !error && <Loading card lines={6} />}
      {d && <div className="rp-body" aria-busy={busy} style={busy ? { opacity: 0.55 } : undefined}><Report key={`${d.kind}:${d.from}`} d={d} go={go} /></div>}
      <Archive go={go} current={d?.issuedAt ? `${d.kind}:${d.from}` : null} today={d?.today ?? null} />
    </main>
  );
}

function Report({ d, go }: { d: ReportView; go: Go }) {
  const late = d.rows.filter((r) => r.pending).map((r) => PLATFORM_NAMES[r.platform]);
  const empty = d.rows.every((r) => r.views.v === null && r.net.v === null && !r.posts.v);
  return (
    <>
      {d.pending && (
        <div className="msg warn">
          {icons.clock} Данные неполные{late.length ? `: ${late.length > 1 && late.length === d.rows.length ? "по всем Площадкам" : late.join(", ")}` : ": ещё нет просмотров Публикаций на 2-е сутки"}.
          {" "}{d.running ? "Период ещё не закончился." : "Досчитаем сами, когда цифры придут."}
        </div>
      )}
      {empty && !d.pending && (
        <div className="msg warn">За этот период цифр нет{d.since && d.since > d.to ? `: сервис собирает их с ${fmtDay(d.since)}.${d.since.slice(0, 4)}` : ""}.</div>
      )}
      <Totals d={d} />
      <section className="rp-two">
        <Chart d={d} />
        <Focus d={d} go={go} />
      </section>
      <Platforms d={d} />
      <Posts d={d} go={go} />
    </>
  );
}

// ---------- цифры и сравнение

const signed = (n: number) => `${n < 0 ? "−" : "+"}${fmtNum(Math.abs(n))}`;
const tone = (n: Num) => (n === null || n === 0 ? "dim" : n > 0 ? "up" : "dn");

/** «↑32%» с подсказкой, с чем сравнили. Сравнить не с чем — ничего. */
function Pct({ c, unit = "" }: { c: Cell; unit?: string }) {
  if (c.pct === null) return null;
  return <span className={`num ${tone(c.pct)}`} title={`Было ${fmtNum(c.base)}${unit}${c.cmp !== c.v ? `, сравниваем с ${fmtNum(c.cmp)}${unit} за те же дни и Площадки` : ""}`}>{fmtPct(c.pct).trim()}</span>;
}
const secs = (v: Num) => (v === null ? "—" : `${v < 10 ? String(Math.round(v * 10) / 10).replace(".", ",") : Math.round(v)} с`);
const watch = (n: { avgWatchSec: Num; avgWatchPct: Num } | null) =>
  !n || (n.avgWatchSec === null && n.avgWatchPct === null) ? "—" : [n.avgWatchSec === null ? "" : secs(n.avgWatchSec), n.avgWatchPct === null ? "" : `${Math.round(n.avgWatchPct)}%`].filter(Boolean).join(" · ");

function Totals({ d }: { d: ReportView }) {
  const t = d.total;
  const kpi = (name: string, value: ReactNode, note: ReactNode, cls = "") => (
    <div className="kp"><small>{name}</small><b className={`num ${cls}`}>{value}</b><div className="d">{note}</div></div>
  );
  const cmp = (c: Cell, none: string) => (c.pct === null ? <>{none}</> : <><Pct c={c} /> {PREV_WORD[d.kind]}</>);
  const none = "сравнить не с чем";
  return (
    <section className="card rp-kpis" aria-label="Итого по всем Площадкам">
      {kpi(d.issuedOn === d.today ? "Подписчики сейчас" : `Подписчики на ${fmtDay(d.issuedOn)}`, fmtNum(t.followers),
        t.net.v === null ? "прирост: —" : <><span className={`num ${tone(t.net.v)}`}>{signed(t.net.v)}</span> за период</>)}
      {kpi("Просмотры", fmtNum(t.views.v), cmp(t.views, t.views.v === null ? "Площадки не отдали" : none), "o")}
      {kpi("Вовлечённость", fmtNum(t.engagement.v), <>{t.engagement.pct !== null && <><Pct c={t.engagement} /> · </>}лайки, комментарии, репосты, сохранения</>)}
      {kpi("Вышло Публикаций", fmtNum(t.posts.v), t.posts.base === null ? none : `было ${fmtNum(t.posts.base)}`, "l")}
    </section>
  );
}

// ---------- график: две шкалы — две полосы друг под другом, дни общие

const W = 640, L = 46, R = 12;
const NET = { top: 30, h: 84 }, VIEWS = { top: 162, h: 104 }, H = 292;

/** Круглая верхняя граница шкалы. */
function nice(max: number): number {
  if (max <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 4, 5, 10].map((k) => k * p).find((x) => x >= max)!;
}
const short = (n: number) => (Math.abs(n) >= 1_000_000 ? `${String(+(n / 1_000_000).toFixed(1)).replace(".", ",")} млн` : Math.abs(n) >= 10_000 ? `${String(+(n / 1000).toFixed(1)).replace(".", ",")} тыс.` : fmtNum(n));

function Chart({ d }: { d: ReportView }) {
  const s = d.series;
  const [on, setOn] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const band = (W - L - R) / s.length;
  const x = (i: number) => L + band * (i + 0.5);
  const nets = s.map((p) => p.net).filter((v): v is number => v !== null);
  const hi = nice(Math.max(0, ...nets));
  const lo = nets.some((v) => v < 0) ? -nice(-Math.min(...nets)) : 0;
  const yn = (v: number) => NET.top + NET.h * (1 - (v - lo) / (hi - lo));
  const vMax = nice(Math.max(0, ...s.map((p) => p.views ?? 0)));
  const yv = (v: number) => VIEWS.top + VIEWS.h * (1 - v / vMax);
  // Нет данных — разрыв линии, а не ноль.
  const parts: { i: number; v: number }[][] = [];
  s.forEach((p, i) => {
    if (p.net === null) return;
    if (i === 0 || s[i - 1]!.net === null) parts.push([]);
    parts.at(-1)!.push({ i, v: p.net });
  });
  const every = Math.ceil(s.length / 8);
  const bw = Math.min(36, band - 4);
  const cur = on === null ? null : s[on] ?? null;
  const none = !nets.length && s.every((p) => p.views === null);
  const pick = (clientX: number, el: Element) => {
    const r = el.getBoundingClientRect();
    setOn(Math.max(0, Math.min(s.length - 1, Math.floor((((clientX - r.left) / r.width) * W - L) / band))));
  };
  return (
    <div className="card">
      <div className="rp-head">
        <div className="lbl"><i />По дням{d.kind === "daily" ? " · последние 2 недели" : ""}</div>
        {!none && <button type="button" className="link" onClick={() => setTable(!table)}>{table ? "График" : "Таблицей"}</button>}
      </div>
      {none ? <div className="sub" style={{ marginTop: 16 }}>Цифр за эти дни нет.</div> : table ? (
        <div className="rp-days"><table>
          <thead><tr><th>День</th><th>Прирост</th><th>Просмотры</th></tr></thead>
          <tbody>{s.map((p) => <tr key={p.day}><td className="num">{fmtDay(p.day)}{p.missing.length > 0 && (p.views !== null || p.net !== null) && <span className="dim" title={`Нет цифр: ${p.missing.map((x) => PLATFORM_NAMES[x]).join(", ")}`}> · не все</span>}</td><td className="num">{p.net === null ? "—" : signed(p.net)}</td><td className="num">{fmtNum(p.views)}</td></tr>)}</tbody>
        </table></div>
      ) : (
        <>
          <div className="rp-plot">
            <svg viewBox={`0 0 ${W} ${H}`} role="img" tabIndex={0} aria-label="Прирост подписчиков и просмотры по дням. Стрелками — по дням."
              onPointerMove={(e) => pick(e.clientX, e.currentTarget)} onPointerDown={(e) => pick(e.clientX, e.currentTarget)} onPointerLeave={() => setOn(null)} onBlur={() => setOn(null)}
              onKeyDown={(e) => {
                const k = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                if (k) { e.preventDefault(); setOn((v) => Math.max(0, Math.min(s.length - 1, v === null ? (k > 0 ? 0 : s.length - 1) : v + k))); }
              }}>
              <text x={L} y={13} className="t">Подписчики, чистый прирост</text>
              <text x={L} y={VIEWS.top - 14} className="t">Просмотры</text>
              {on !== null && <rect x={L + band * on} y={NET.top - 4} width={band} height={VIEWS.top + VIEWS.h - NET.top + 4} className="cross" />}
              {[...new Set([hi, 0, lo])].map((v) => <g key={v}><line x1={L} x2={W - R} y1={yn(v)} y2={yn(v)} className={v === 0 ? "ax" : "gr"} /><text x={L - 8} y={yn(v) + 3.5} textAnchor="end">{v > 0 ? "+" : ""}{short(v)}</text></g>)}
              {[vMax, vMax / 2, 0].map((v) => <g key={v}><line x1={L} x2={W - R} y1={yv(v)} y2={yv(v)} className={v === 0 ? "ax" : "gr"} /><text x={L - 8} y={yv(v) + 3.5} textAnchor="end">{short(v)}</text></g>)}
              {s.map((p, i) => {
                if (!p.views) return null;
                const h = Math.max(1.5, VIEWS.top + VIEWS.h - yv(p.views)), r = Math.min(4, h, bw / 2), [a, y, b] = [x(i) - bw / 2, VIEWS.top + VIEWS.h - h, VIEWS.top + VIEWS.h];
                return <path key={p.day} className={`bar${p.missing.length ? " part" : ""}`} d={`M${a} ${b}V${y + r}Q${a} ${y} ${a + r} ${y}H${a + bw - r}Q${a + bw} ${y} ${a + bw} ${y + r}V${b}Z`} />;
              })}
              {parts.map((g) => <polyline key={g[0]!.i} className="line" points={g.map((p) => `${x(p.i)},${yn(p.v)}`).join(" ")} />)}
              {parts.flat().map((p) => <circle key={p.i} className={`dot${s[p.i]!.missing.length ? " part" : ""}`} cx={x(p.i)} cy={yn(p.v)} r={s.length > 14 && p.i !== on ? 2.5 : 4} />)}
              {s.map((p, i) => ((s.length - 1 - i) % every === 0 ? <text key={p.day} x={x(i)} y={H - 8} textAnchor="middle" className={d.kind === "daily" && p.day === d.from ? "me" : ""}>{fmtDay(p.day)}</text> : null))}
            </svg>
            {cur && on !== null && (
              <div className={`rp-tip${on > s.length / 2 ? " left" : ""}`} style={{ left: `${(x(on) / W) * 100}%` }} role="status">
                <b className="num">{fmtDay(cur.day)}</b>
                <span>Прирост <b className="num">{cur.net === null ? "—" : signed(cur.net)}</b></span>
                <span>Просмотры <b className="num">{fmtNum(cur.views)}</b></span>
                {cur.missing.length > 0 && <small>нет цифр: {cur.missing.map((p) => PLATFORM_NAMES[p]).join(", ")}</small>}
              </div>
            )}
          </div>
          {s.some((p) => p.missing.length > 0 && (p.views !== null || p.net !== null)) && <div className="sub"><span className="rp-part" aria-hidden />бледный столбик или пустая точка: часть Площадок цифр за этот день не отдала</div>}
        </>
      )}
    </div>
  );
}

// ---------- «Залетело» или лучшая за период

export function ReviewText({ r }: { r: Review }) {
  return (
    <>
      <div className="why">{r.reasons.map((x, i) => <div key={i}><b className="num">{i + 1}</b><span>{x}</span></div>)}</div>
      <div className="tip"><small>Что повторить</small>{r.advice}</div>
    </>
  );
}

const PERIOD_WORD: Record<ReportKind, string> = { daily: "день", weekly: "неделю", monthly: "месяц" };
const NO_REVIEW = {
  ready: "",
  waiting: "Разбор ИИ ещё не готов, попробуем ночью.",
  failed: "Разбор ИИ не получился: три попытки прошли.",
  none: "Разбора нет: ИИ пишет его, только когда выходит Отчёт.",
};

function Focus({ d, go }: { d: ReportView; go: Go }) {
  const [all, setAll] = useState(false);
  const list = d.focus.ids.map((id) => d.posts.find((p) => p.publicationId === id)).filter((p) => !!p);
  return (
    <div className="card">
      <div className="lbl"><i className="o" />{d.focus.viral ? `Залетело${list.length > 1 ? ` · ${list.length}` : ""}` : "Лучшая за период"}</div>
      {!list.length && (
        <div className="sub" style={{ marginTop: 16 }}>
          {!d.posts.length ? `Публикаций за ${d.kind === "weekly" ? "эту" : "этот"} ${PERIOD_WORD[d.kind]} не было.`
            : d.posts.some((p) => p.pending) ? "Выберем, когда придут просмотры на 2-е сутки." : "Просмотров по Публикациям Площадки не отдали."}
        </div>
      )}
      {(all ? list : list.slice(0, 2)).map((p) => {
        const r = d.reviews[p.publicationId];
        return (
          <article className="hot" key={p.publicationId}>
            <div className="hot-th">
              <Thumb id={p.videoId} thumb={p.thumb} />
              {p.ratio !== null && <span className={`x num${p.viral ? "" : " g"}`}>{fmtRatio(p.ratio)}</span>}
            </div>
            <div style={{ minWidth: 0 }}>
              <h3><Link to={`/videos/${p.videoId}`} go={go}>{p.title}</Link></h3>
              <div className="m num">{PLATFORM_NAMES[p.platform]} · {fmtTime(p.publishedAt)} · {fmtNum(p.viewsDay2)} {plural(p.viewsDay2 ?? 0, "просмотр", "просмотра", "просмотров")} на 2‑е сутки</div>
              {!p.viral && <div className="m">{p.sample < MEDIAN_MIN
                ? `О «Залетело» судить рано: для сравнения есть ${p.sample} из ${MEDIAN_MIN} прежних Публикаций.`
                : `Порог «Залетело» (${fmtRatio(d.factor)}) не пройден.`}</div>}
              {r ? <ReviewText r={r} /> : <div className="sub" style={{ marginTop: 12 }}>{NO_REVIEW[d.reviewState[p.publicationId] ?? "none"]}</div>}
            </div>
          </article>
        );
      })}
      {list.length > 2 && <button type="button" className="btn sm gh" style={{ marginTop: 16 }} onClick={() => setAll(!all)}>{all ? "Свернуть" : `Показать ещё ${list.length - 2}`}</button>}
    </div>
  );
}

// ---------- по Площадкам: таблица, на телефоне — карточки

function Growth({ r }: { r: PlatformRow }) {
  if (r.netOnly) return r.net.v === null ? <>—</> : <><span className={tone(r.net.v)}>{signed(r.net.v)}</span> <small className="in" title="Сколько пришло и ушло, Площадка не говорит: это разница числа подписчиков">чист.</small></>;
  if (r.gained.v === null && r.lost.v === null) return <span title="Площадка не отдала. Instagram и Facebook молчат, пока подписчиков меньше 100">—</span>;
  return <><span className={r.gained.v ? "up" : ""}>{r.gained.v === null ? "—" : `+${fmtNum(r.gained.v)}`}</span> / <span className={r.lost.v ? "dn" : ""}>{r.lost.v === null ? "—" : `−${fmtNum(r.lost.v)}`}</span></>;
}
const Val = ({ c, f = fmtNum, wait }: { c: Cell; f?: (v: Num) => string; wait?: boolean }) => (
  <>{c.v === null && wait ? <span title="Цифры ещё не пришли">{icons.clock}<span className="vh">Цифры ещё не пришли</span></span> : f(c.v)}{c.pct !== null && <small><Pct c={c} unit={f === secs ? " с" : ""} /></small>}</>
);

function Platforms({ d }: { d: ReportView }) {
  const t = d.total;
  const cells = (r: PlatformRow): [string, ReactNode][] => [
    ["Подписчики", fmtNum(r.followers)],
    ["Пришло / ушло", <Growth r={r} />],
    ["Просмотры", <Val c={r.views} wait={r.pending} />],
    ["Охват", <Val c={r.reach} />],
    ["Вовлечённость", <Val c={r.engagement} />],
    ["Средний досмотр", <Val c={r.avgWatchSec} f={secs} />],
    ["Публикаций", fmtNum(r.posts.v)],
  ];
  const total: [string, ReactNode][] = [
    ["Подписчики", fmtNum(t.followers)],
    ["Чистый прирост", t.net.v === null ? "—" : <><span className={tone(t.net.v)}>{signed(t.net.v)}</span> <small className="in">чист.</small></>],
    ["Просмотры", <Val c={t.views} />],
    ["Охват", <Val c={t.reach} />],
    ["Вовлечённость", <Val c={t.engagement} />],
    ["Средний досмотр", <span title="Ролики на Площадках разной длины, общий досмотр не считаем">—</span>],
    ["Публикаций", fmtNum(t.posts.v)],
  ];
  const name = (r: PlatformRow) => <div className="pn"><span className="ico">{PLATFORM_ABBR[r.platform]}</span>{PLATFORM_NAMES[r.platform]}{r.pending && <span className="dim" title="Данные неполные">{icons.clock}<span className="vh">Данные неполные</span></span>}</div>;
  if (!d.rows.length) return null;
  return (
    <section className="card">
      <div className="lbl"><i />По Площадкам</div>
      <div className="tbl-wrap rp-wide">
        <table className="rp-t">
          <thead><tr><th>Площадка</th>{["Подписчики", "Пришло / ушло", "Просмотры", "Охват", "Вовлеч.", "Досмотр", "Публикаций"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>
            {d.rows.map((r) => <tr key={r.platform}><td>{name(r)}</td>{cells(r).map(([k, v]) => <td key={k} className="num">{v}</td>)}</tr>)}
            <tr className="tot"><td>Итого</td>{total.map(([k, v]) => <td key={k} className="num">{v}</td>)}</tr>
          </tbody>
        </table>
      </div>
      <div className="rp-cards">
        {[...d.rows.map((r) => ({ key: r.platform as string, head: name(r), list: cells(r) })), { key: "total", head: <div className="pn">Итого</div>, list: total }].map((c) => (
          <div className="rp-pc" key={c.key}>{c.head}<dl>{c.list.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="num">{v}</dd></div>)}</dl></div>
        ))}
      </div>
      {d.kind !== "daily" && <div className="sub" style={{ marginTop: 12 }}>Охват: сумма по дням, один человек может попасть в неё несколько раз.</div>}
    </section>
  );
}

// ---------- Публикации периода

type Post = ReportView["posts"][number];
const COLS: { id: string; label: string; v: (p: Post) => string | Num; show?: (p: Post) => ReactNode }[] = [
  { id: "title", label: "Видео", v: (p) => p.title.toLowerCase() },
  { id: "platform", label: "Площадка", v: (p) => PLATFORM_NAMES[p.platform], show: (p) => PLATFORM_NAMES[p.platform] },
  { id: "at", label: "Вышла", v: (p) => p.publishedAt, show: (p) => <span className="num">{fmtTime(p.publishedAt)}</span> },
  { id: "views", label: "Просмотры", v: (p) => p.numbers?.views ?? null, show: (p) => fmtNum(p.numbers?.views ?? null) },
  { id: "reach", label: "Охват", v: (p) => p.numbers?.reach ?? null, show: (p) => fmtNum(p.numbers?.reach ?? null) },
  { id: "eng", label: "Вовлеч.", v: (p) => p.numbers?.engagement ?? null, show: (p) => fmtNum(p.numbers?.engagement ?? null) },
  { id: "watch", label: "Досмотр", v: (p) => p.numbers?.avgWatchSec ?? null, show: (p) => watch(p.numbers) },
];

function Posts({ d, go }: { d: ReportView; go: Go }) {
  const [sort, setSort] = useState({ id: "views", desc: true });
  const col = COLS.find((c) => c.id === sort.id)!;
  const list = [...d.posts].sort((a, b) => {
    const [x, y] = [col.v(a), col.v(b)];
    // «—» всегда внизу, в какую сторону ни сортируй.
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return (typeof x === "string" ? x.localeCompare(y as string, "ru") : x - (y as number)) * (sort.desc ? -1 : 1);
  });
  const by = (id: string) => setSort((s) => (s.id === id ? { id, desc: !s.desc } : { id, desc: !["title", "platform"].includes(id) }));
  const badge = (p: Post) => p.viral && <span className="badge num wic" title="Залетело">{icons.rocket}{fmtRatio(p.ratio!)}</span>;
  const taken = d.posts.map((p) => p.numbers?.takenOn).filter((x) => !!x).sort().at(-1);
  return (
    <section className="card">
      <div className="lbl"><i />Публикации периода · {d.posts.length}</div>
      {!list.length ? <div className="sub" style={{ marginTop: 16 }}>За этот период ничего не выходило.</div> : (
        <>
          <div className="sub" style={{ marginTop: 8 }}>Цифры накоплены с выхода Публикации{taken ? `, сняты ${fmtDay(taken!)}` : ""}.</div>
          <div className="tbl-wrap rp-wide">
            <table className="rp-t rp-posts">
              <thead><tr>{COLS.map((c) => (
                <th key={c.id} aria-sort={sort.id === c.id ? (sort.desc ? "descending" : "ascending") : undefined}>
                  <button type="button" className={sort.id === c.id ? "s" : ""} onClick={() => by(c.id)}>{c.label}{sort.id === c.id ? (sort.desc ? " ↓" : " ↑") : ""}</button>
                </th>
              ))}</tr></thead>
              <tbody>{list.map((p) => (
                <tr key={p.publicationId} onClick={() => go(`/videos/${p.videoId}`)}>
                  <td><div className="pt"><Thumb id={p.videoId} thumb={p.thumb} className="th thm" /><span onClick={(e) => e.stopPropagation()}><Link to={`/videos/${p.videoId}`} go={go}>{p.title}</Link></span>{badge(p)}</div></td>
                  {COLS.slice(1).map((c) => <td key={c.id} className="num">{c.show!(p)}</td>)}
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="rp-cards">
            <label className="rp-sort"><span className="dim">Сортировка</span>
              <select value={sort.id} onChange={(e) => setSort({ id: e.target.value, desc: !["title", "platform"].includes(e.target.value) })}>
                {COLS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
              <button type="button" className="btn ic" aria-label={sort.desc ? "По возрастанию" : "По убыванию"} onClick={() => by(sort.id)}>{sort.desc ? "↓" : "↑"}</button>
            </label>
            {list.map((p) => (
              <Link key={p.publicationId} to={`/videos/${p.videoId}`} go={go} className="rp-pc">
                <div className="pt"><Thumb id={p.videoId} thumb={p.thumb} className="th thm" /><div style={{ minWidth: 0 }}><b>{p.title}</b><small>{PLATFORM_NAMES[p.platform]} · {fmtTime(p.publishedAt)}</small></div>{badge(p)}</div>
                <dl>{COLS.slice(3).map((c) => <div key={c.id}><dt>{c.label}</dt><dd className="num">{c.show!(p)}</dd></div>)}</dl>
              </Link>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

// ---------- архив выпусков

function Archive({ go, current, today }: { go: Go; current: string | null; today: string | null }) {
  const [kind, setKind] = useState<ReportKind | "all">("all");
  const [data, setData] = useState<{ items: ArchiveItem[]; more: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ask = useRef(0);
  const load = (k: ReportKind | "all", before?: number) => {
    const n = ++ask.current;
    api<{ items: ArchiveItem[]; more: boolean }>(`/reports/archive?kind=${k}${before ? `&before=${before}` : ""}`)
      .then((r) => { if (n === ask.current) { setData((d) => (before && d ? { more: r.more, items: [...d.items, ...r.items] } : r)); setError(null); } })
      .catch((e) => { if (n === ask.current) setError(e instanceof ApiError ? e.message : "Сервер не отвечает"); });
  };
  useEffect(() => load(kind), [kind]);
  return (
    <section className="card">
      <div className="rp-head">
        <div className="lbl"><i />Архив выпусков</div>
        <Seg value={kind} options={[["all", "Все"], ...KINDS]} onChange={setKind} />
      </div>
      <ErrorMsg error={error} />
      {data && !data.items.length && <div className="sub" style={{ marginTop: 16 }}>Выпусков пока нет.</div>}
      <div className="arch-l">
        {data?.items.map((a) => (
          <Link key={a.id} to={reportPath(a.kind, a.from)} go={go} className={`ar${current === `${a.kind}:${a.from}` ? " on" : ""}`}>
            <span className={`tg-k ${a.kind}`}>{KIND_LABEL[a.kind]}</span>
            <b className="num">{periodLabel(a.kind, a, today ?? a.issuedAt.slice(0, 10))}{a.pending && <span title="Данные неполные"> {icons.clock}</span>}</b>
            <span className="num dim">{fmtTime(a.issuedAt)}</span>
          </Link>
        ))}
      </div>
      {data?.more && <button className="btn sm gh" style={{ marginTop: 12 }} onClick={() => load(kind, data.items.at(-1)!.id)}>Показать ещё</button>}
    </section>
  );
}

// ---------- карточка Видео: цифры одной Публикации

export function PubNumbers({ n }: { n: PostNumbers & { hit: { ratio: number; review: Review | null } | null } }) {
  return (
    <div className="pub-n">
      <dl>
        <div><dt>Просмотры</dt><dd className="num">{fmtNum(n.views)}</dd></div>
        <div><dt>Охват</dt><dd className="num">{fmtNum(n.reach)}</dd></div>
        <div><dt>Вовлечённость</dt><dd className="num">{fmtNum(n.engagement)}</dd></div>
        <div><dt>Досмотр</dt><dd className="num">{watch(n)}</dd></div>
      </dl>
      <div className="sub">Сняты {fmtDay(n.takenOn)}.</div>
      {n.hit && (
        <div className="hit">
          <b>{icons.rocket} Залетело <span className="num">{fmtRatio(n.hit.ratio)}</span> к обычному</b>
          {n.hit.review ? <ReviewText r={n.hit.review} /> : <div className="sub">Разбор ИИ появится вместе с Отчётом.</div>}
        </div>
      )}
    </div>
  );
}
