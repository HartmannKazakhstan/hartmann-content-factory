// Идеи → Подборки и «Все идеи» (тикет 42) по образцу prototypes/design/ideas-dark.html. Только Админы.
import { useEffect, useState } from "react";
import { TOPIC_WARNING, digestPath, shortNum, videoTitle } from "../../src/domain/digest-ideas.ts";
import { plural, usd } from "../../src/domain/notes.ts";
import type { DigestArchive, DigestView } from "../../src/services/digests.ts";
import type { IdeasList } from "../../src/services/ideas.ts";
import { icons } from "../icons.tsx";
import { ErrorMsg, Link, Loading, Seg, api, fmtTime, useApi, useToast } from "../lib.tsx";
import { IdeasTabs, ScenarioCard, errText } from "./ideas.tsx";

type Go = (to: string) => void;
type Digest = NonNullable<DigestView["digest"]>;
type Video = Digest["topics"][number]["videos"][number];

const videosWord = (n: number) => `${n} ${plural(n, "ролик", "ролика", "роликов")}`;
const ideasWord = (n: number) => `${n} ${plural(n, "идея", "идеи", "идей")}`;

export function DigestsScreen({ path, go }: { path: string; go: Go }) {
  const sel = Number(/(\d+)$/.exec(path)?.[1]) || null;
  const { data, error, reload } = useApi<DigestView>(sel ? `/digests/${sel}` : "/digests/last");
  const archive = useApi<DigestArchive>("/digests");
  const [ask, setAsk] = useState<"collect" | "more" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toast, show] = useToast();
  const d = data?.digest?.status === "collected" ? data.digest : null;
  const collecting = !!data?.pending && !data.pending.failed;
  const writing = !!d?.ideas.writing;

  useEffect(() => { setAsk(null); setErr(null); }, [sel]);
  useEffect(() => {
    if (!collecting && !writing) return;
    const t = setInterval(reload, 5000);
    return () => clearInterval(t);
  }, [collecting, writing, reload]);
  // Выпуск собрался или идеи дописаны — в архиве новые числа.
  const { reload: reloadArchive } = archive;
  useEffect(() => { if (!collecting && !writing) reloadArchive(); }, [collecting, writing, reloadArchive]);

  const call = async (to: string, body: unknown = {}) => {
    setAsk(null);
    setErr(null);
    try {
      await api(to, body);
      reload();
    } catch (e) {
      setErr(errText(e));
    }
  };

  return (
    <main className="ideas">
      <header className="top">
        <div>
          <h1>Идеи</h1>
          <div className="sub">Чужие ролики по нашим Темам, которые выстрелили, и Сценарии для нас</div>
        </div>
        <span className="sp" />
        <IdeasTabs on="digests" admin go={go} />
      </header>
      <ErrorMsg error={error ?? err} />
      {!data && !error && <Loading card />}

      {data && (
        <div className="dg-head">
          <div>
            <h2>{d ? `Подборка · ${d.period}` : "Подборок пока нет"}</h2>
            <div className="sub">
              {d && <>Выпуск от {fmtTime(d.createdAt)}{d.manual ? ", внеочередной" : ""} · </>}
              {data.nextAt ? `следующий ${fmtTime(data.nextAt)}` : "расписание выключено"} · <Link className="dg-link" to="/settings/ideas" go={go}>Темы и расписание</Link>
            </div>
          </div>
          <span className="sp" />
          {sel && archive.data && sel !== archive.data.items[0]?.id && <button type="button" className="btn" onClick={() => go(digestPath())}>К последнему</button>}
          <button type="button" className="btn" disabled={collecting || data.manualUsed || ask === "collect"} title={data.manualUsed ? "Раз в сутки, сегодня уже собирали" : undefined} onClick={() => setAsk("collect")}>
            {collecting ? "Собирается…" : data.manualUsed ? "Сегодня уже собрано" : "Собрать сейчас"}
          </button>
        </div>
      )}

      {ask === "collect" && data && (
        <Ask yes="Собрать" onYes={() => call("/digests")} onNo={() => setAsk(null)}>
          Внеочередной выпуск, не чаще раза в сутки. Apify спишет около {usd(data.cost.usd)} из бесплатных $5 в месяц, не больше {usd(data.cost.maxUsd)}. Ещё до $0,05 расшифровка в OpenAI и примерно {usd(data.cost.claudeUsd + data.cost.checkUsd)} проверка темы, разбор и Сценарии Claude, в пределах потолка расходов.
        </Ask>
      )}
      {collecting && <div className="nx-gen" role="status" style={{ marginTop: 0 }}><span className="spin" />Собираем новый выпуск, обычно несколько минут. Можно уйти с экрана.</div>}
      {data?.pending?.failed && <div className="msg err">Выпуск от {fmtTime(data.pending.at)} не собран: {data.pending.error ?? "причина неизвестна"}</div>}

      {d && (
        <>
          <Stats d={d} />
          {d.notes.length > 0 && (
            <div className="msg warn">
              {d.notes.map((n) => <div key={n}>{n}</div>)}
              {d.sources.filter((s) => s.error).map((s) => <div key={s.source}>{s.name}: {s.error}</div>)}
            </div>
          )}

          {d.topicError && <div className="msg warn">{TOPIC_WARNING}: {d.topicError}</div>}

          <section>
            <div className="head-row">
              <div className="lbl"><i />Идеи для нас</div>
              <span className="sp" />
              {d.topics.some((t) => t.videos.length > 0) && <button type="button" className="btn ai sm" disabled={writing || ask === "more"} onClick={() => setAsk("more")}>Ещё идеи</button>}
            </div>
            {ask === "more" && (
              <div style={{ marginTop: 14 }}>
                <Ask yes="Написать" onYes={() => call(`/digests/${d.id}/more`)} onNo={() => setAsk(null)}>
                  Claude напишет {d.ideas.want} новых Сценария по роликам этого выпуска, это примерно до {usd(data!.cost.claudeUsd)} в пределах потолка расходов.
                </Ask>
              </div>
            )}
            {d.ideas.lastError && !writing && (
              <div className="msg err" style={{ marginTop: 14 }}>ИИ не дописал выпуск: {d.ideas.lastError}{d.ideas.retry ? ". Через полчаса попробуем ещё раз сами." : ""}</div>
            )}
            {!d.ideas.scenarios.length && !writing && <div className="nx-none">Сценариев по этому выпуску нет.</div>}
            {d.ideas.scenarios.length > 0 && (
              <div className="nx-ideas">
                {d.ideas.scenarios.map((s, i) => <ScenarioCard key={s.id} s={s} n={i + 1} onStatus={(status) => call(`/scenarios/${s.id}/status`, { status })} show={show} />)}
              </div>
            )}
            {writing && <div className="nx-gen" role="status"><span className="spin" />ИИ разбирает ролики и пишет {d.ideas.want} Сценария, обычно несколько минут. Можно уйти с экрана.</div>}
          </section>

          <section className="card">
            <div className="lbl"><i className="o" />Выстрелило по Темам</div>
            {d.topics.map((t) => (
              <div key={t.name} className="dg-topic">
                <div className="dg-th"><b>{t.name}</b>{t.videos.length > 0 && <span>{videosWord(t.videos.length)}</span>}</div>
                {t.videos.length ? <div className="dg-vids">{t.videos.map((v) => <VideoCard key={v.id} v={v} />)}</div> : <div className="nx-none">Свежих хитов нет: ни один ролик не прошёл отбор.</div>}
              </div>
            ))}
            {d.dropped.length > 0 && (
              <details className="dg-drop">
                <summary>Отсеяно не по теме: {d.dropped.length}</summary>
                <ul>
                  {d.dropped.map((v) => (
                    <li key={v.key}>
                      <a className="dg-link" href={v.url} target="_blank" rel="noreferrer noopener">{v.title}</a>
                      <span>{v.source} · нашли по «{v.query}» · решили {v.by === "caption" ? "по подписи" : "по речи и обложке"}{v.why && `: ${v.why}`}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        </>
      )}

      <ErrorMsg error={archive.error} />
      {!!archive.data?.items.length && (
        <section className="card">
          <div className="lbl"><i />Архив выпусков</div>
          <div className="dg-arch">
            {archive.data.items.map((a) => (
              <button key={a.id} type="button" aria-current={a.id === d?.id} className={a.id === d?.id ? "on" : ""} onClick={() => { go(digestPath(a.id)); window.scrollTo(0, 0); }}>
                <b className="num">{a.period}</b>
                {a.manual && <span className="tag">внеочередной</span>}
                <span>{videosWord(a.videos)} · {ideasWord(a.ideas)}</span>
              </button>
            ))}
          </div>
        </section>
      )}
      {toast}
    </main>
  );
}

function Ask({ children, yes, onYes, onNo }: { children: React.ReactNode; yes: string; onYes: () => void; onNo: () => void }) {
  return (
    <div className="nx-ask" style={{ marginTop: 0 }}>
      <span style={{ flex: 1, minWidth: 240 }}>{children}</span>
      <button type="button" className="btn p" onClick={onYes}>{yes}</button>
      <button type="button" className="btn" onClick={onNo}>Отмена</button>
    </div>
  );
}

function Stats({ d }: { d: Digest }) {
  const on = d.sources.filter((s) => s.status !== "off");
  const sum = (k: "received" | "hits") => on.reduce((n, s) => n + s[k], 0);
  const videos = d.topics.reduce((n, t) => n + t.videos.length, 0);
  return (
    <section className="card dg-stats">
      <div><small>Найдено роликов</small><b className="num">{sum("received")}</b><span>{on.map((s) => `${s.name} ${s.received}`).join(" · ")}</span></div>
      <div><small>Выстрелило</small><b className="num" style={{ color: "var(--orange2)" }}>{videos}</b><span>лучшие из {sum("hits")}, прошедших порог</span></div>
      <div><small>Идей для нас</small><b className="num" style={{ color: "var(--lime)" }}>{d.ideas.scenarios.length}</b><span>под TikTok и Reels</span></div>
      <div>
        <small>Кредит Apify</small>
        {d.credit ? (
          <>
            <b className="num">{usd(Math.max(0, d.credit.maxUsd - d.credit.usedUsd))}</b>
            <span>осталось из {usd(d.credit.maxUsd)} на месяц{d.apifyUsd !== null && <> · выпуск {usd(d.apifyUsd)}</>}</span>
            <div className="dg-meter"><span style={{ width: `${Math.min(100, Math.max(0, (1 - d.credit.usedUsd / Math.max(d.credit.maxUsd, 0.01)) * 100))}%` }} /></div>
          </>
        ) : <><b className="num">?</b><span>Apify не сообщил остаток</span></>}
      </div>
    </section>
  );
}

function VideoCard({ v }: { v: Video }) {
  const [bad, setBad] = useState(false);
  return (
    <div className="dg-vid">
      <a className="dg-cov" href={v.url} target="_blank" rel="noreferrer noopener" tabIndex={-1} aria-hidden="true">
        {v.cover && !bad && <img src={`/api/digests/covers/${v.id}`} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />}
        <span>{v.source}</span>
      </a>
      <div style={{ minWidth: 0 }}>
        <b>{videoTitle(v, 110)}</b>
        <div className="au">{v.author} · {fmtTime(v.publishedAt).replace(/ \d\d:\d\d$/, "")} · {Math.round(v.durationSec)} с</div>
        <div className="nums num"><span className="wic" title="Просмотры">{icons.eye}{shortNum(v.views)}</span><em>{shortNum(v.viewsPerDay)}/сут</em></div>
        {v.reasons.length ? <ul>{v.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : <div className="au">Разбора ИИ нет</div>}
        <a className="dg-link" href={v.url} target="_blank" rel="noreferrer noopener">Открыть {icons.external}</a>
        {v.transcript ? <details><summary>Расшифровка</summary><p>{v.transcript}</p></details> : <div className="au">Без расшифровки{v.transcriptNote ? `: ${v.transcriptNote}` : ""}</div>}
      </div>
    </div>
  );
}

// ---------- «Все идеи»

const STATUS = [["", "Все"], ["new", "Новые"], ["work", "В работе"], ["done", "Снято"], ["rejected", "Не подходит"]] as [string, string][];
const SOURCE = [["", "Отовсюду"], ["note", "Заметки"], ["digest", "Подборки"], ["hit", "Наши хиты"]] as [string, string][];

export function AllIdeasScreen({ go }: { go: Go }) {
  const [status, setStatus] = useState("");
  const [source, setSource] = useState("");
  const [limit, setLimit] = useState(30);
  const { data, error, reload } = useApi<IdeasList>(`/scenarios?status=${status}&source=${source}&limit=${limit}`);
  const [err, setErr] = useState<string | null>(null);
  const [toast, show] = useToast();
  const change = async (id: number, to: string) => {
    setErr(null);
    try {
      await api(`/scenarios/${id}/status`, { status: to });
      reload();
    } catch (e) {
      setErr(errText(e));
    }
  };
  return (
    <main className="ideas">
      <header className="top">
        <div>
          <h1>Идеи</h1>
          <div className="sub">Все Сценарии вместе: из Заметок, Подборок и Наших хитов</div>
        </div>
        <span className="sp" />
        <IdeasTabs on="all" admin go={go} />
      </header>
      <div className="dg-filter">
        <Seg value={status} options={STATUS} onChange={(v) => { setStatus(v); setLimit(30); }} />
        <Seg value={source} options={SOURCE} onChange={(v) => { setSource(v); setLimit(30); }} />
        {data && <span className="dim">{ideasWord(data.total)}</span>}
      </div>
      <ErrorMsg error={error ?? err} />
      {!data && !error && <Loading card />}
      {data && !data.items.length && <div className="nx-none" style={{ marginTop: 0 }}>{status || source ? "С таким фильтром идей нет." : "Идей пока нет. Они появятся из Заметок, Подборок и Наших хитов."}</div>}
      {!!data?.items.length && (
        <div className="nx-ideas" style={{ marginTop: 0 }}>
          {data.items.map((s, i) => <ScenarioCard key={s.id} s={s} n={i + 1} origin={s.origin} go={go} onStatus={(to) => change(s.id, to)} show={show} />)}
        </div>
      )}
      {data && data.items.length < data.total && <div><button type="button" className="btn" onClick={() => setLimit(limit + data.page)}>Показать ещё</button></div>}
      {toast}
    </main>
  );
}
