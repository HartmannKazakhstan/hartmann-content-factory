// Идеи → Наши хиты (тикет 47): залетевшие Видео и лучшие за неделю, причины из Отчёта, Сценарии. Только Админы.
import { useEffect, useState } from "react";
import { HIT_COUNT, hitPath, scenariosWord } from "../../src/domain/hits.ts";
import { fmtNum, fmtRatio } from "../../src/domain/report.ts";
import { plural } from "../../src/domain/notes.ts";
import type { HitCard, HitView } from "../../src/services/hit-scenarios.ts";
import { icons } from "../icons.tsx";
import { ErrorMsg, Link, Loading, Thumb, api, useApi, useToast } from "../lib.tsx";
import { IdeasTabs, ScenarioCard, errText } from "./ideas.tsx";
import { ReviewText } from "./reports.tsx";

type Go = (to: string) => void;

export function HitsScreen({ path, go }: { path: string; go: Go }) {
  const sel = Number(/(\d+)$/.exec(path)?.[1]) || null;
  const list = useApi<{ items: HitCard[] }>("/hits");
  const [toast, show] = useToast();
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
          <div className="sub">Сценарии по нашим Видео, которые сработали лучше других</div>
        </div>
        <span className="sp" />
        <IdeasTabs on="hits" admin go={go} />
      </header>
      <div className={`nx-grid${sel ? " has-sel" : ""}`}>
        <div className="nx-col">
          <ErrorMsg error={list.error} />
          {list.data && !list.data.items.length && (
            <div className="nx-none" style={{ marginTop: 0 }}>
              Пока пусто. Когда Видео залетит, вместе с Отчётом здесь появятся {HIT_COUNT.viral} {scenariosWord(HIT_COUNT.viral)} по нему, а с каждым недельным Отчётом ещё {HIT_COUNT.weekly} по лучшему Видео недели.
            </div>
          )}
          {list.data?.items.map((h) => (
            <button key={h.videoId} type="button" className={`nx-note${h.videoId === sel ? " sel" : ""}`} onClick={() => go(hitPath(h.videoId))}>
              <Thumb id={h.videoId} thumb={h.thumb} className="th hit-th" />
              <div style={{ minWidth: 0 }}>
                <div className="t">{h.title}</div>
                <Marks h={h} />
                <div className="nx-m">
                  <span>{h.foundOn}</span>
                  {h.writing ? <span className="nx-in l">пишутся Сценарии…</span> : <span className="wic" title="Сценариев">{icons.film}{h.scenarios}<span className="vh">Сценариев</span></span>}
                </div>
              </div>
            </button>
          ))}
        </div>
        <div className="nx-col">
          {sel ? (
            <HitDetail key={sel} id={sel} go={go} onChanged={list.reload} show={show} />
          ) : (
            <div className="card nx-none" style={{ marginTop: 0 }}>Выбери Видео слева: здесь будет, почему оно сработало, и Сценарии по нему.</div>
          )}
        </div>
      </div>
      {toast}
    </main>
  );
}

/** «🚀 Залетело», «🏆 Лучшее за неделю» и пометка «порог не пройден». */
function Marks({ h }: { h: HitCard }) {
  return (
    <div className="hit-marks">
      {h.viral && <span className="badge num wic">{icons.rocket}Залетело{h.viral.ratio === null ? "" : ` ${fmtRatio(h.viral.ratio)}`} · {h.viral.platformName}</span>}
      {h.weeks.map((w) => <span key={w.label} className="tag wic">{icons.trophy}Лучшее за {w.label}</span>)}
      {h.weeks.some((w) => w.below) && <span className="tag or">порог не пройден</span>}
    </div>
  );
}

function HitDetail({ id, go, onChanged, show }: { id: number; go: Go; onChanged: () => void; show: (m: string) => void }) {
  const { data: h, error, reload } = useApi<HitView>(`/hits/${id}`);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const writing = h?.groups.some((g) => g.writing);
  useEffect(() => {
    if (!writing) return;
    const t = setInterval(reload, 4000);
    return () => clearInterval(t);
  }, [writing, reload]);

  const call = async (path: string, body: unknown, msg?: string) => {
    setBusy(true);
    setErr(null);
    try {
      await api(path, body);
      reload();
      onChanged();
      if (msg) show(msg);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const back = <button type="button" className="btn sm ghost nx-back" onClick={() => go(hitPath())} style={{ marginBottom: 10 }}>← Все хиты</button>;
  if (error) return <div className="card">{back}<ErrorMsg error={error} /></div>;
  if (!h) return <Loading card />;

  return (
    <>
      <section className="card">
        {back}
        <div className="hot" style={{ marginTop: 0 }}>
          <div className="hot-th"><Link to={`/videos/${h.videoId}`} go={go}><Thumb id={h.videoId} thumb={h.thumb} /></Link></div>
          <div style={{ minWidth: 0 }}>
            <h3><Link to={`/videos/${h.videoId}`} go={go}>{h.title}</Link></h3>
            <Marks h={h} />
            {h.posts.map((p) => (
              <div key={p.platform} className="hit-post">
                <div className="m num">
                  {p.platformName}{p.ratio === null ? "" : ` · ${fmtRatio(p.ratio)} к обычному`}
                  {p.views === null ? "" : ` · ${fmtNum(p.views)} ${plural(p.views, "просмотр", "просмотра", "просмотров")}`}
                </div>
                {p.review ? <ReviewText r={p.review} /> : <div className="sub" style={{ marginTop: 8 }}>Разбора ИИ по этой Публикации пока нет.</div>}
              </div>
            ))}
          </div>
        </div>
        <ErrorMsg error={err} />
      </section>

      {h.groups.map((g) => (
        <section key={g.hitId} className="card">
          <div className="head-row">
            <div>
              <div className="lbl"><i className={g.kind === "viral" ? "" : "o"} />{g.week ? `Лучшее за ${g.week.label}` : "Залетело"} · {g.scenarioList.at(-1)?.model ?? h.model}</div>
              {g.week?.below && <div className="hit-below">{g.week.below}</div>}
            </div>
            <button
              type="button"
              className="btn ai sm"
              disabled={busy || g.writing}
              onClick={() => call(`/hits/${h.videoId}/more`, { hitId: g.hitId }, "Пишу Сценарии")}
            >
              {g.scenarioList.length || g.writing ? "Ещё сценарии" : "Написать сейчас"}
            </button>
          </div>
          {g.lastError && !g.writing && (
            <div className="msg err" style={{ marginTop: 12 }}>Сценарии не написаны: {g.lastError}{g.retry ? ". Через полчаса попробуем ещё раз сами." : ""}</div>
          )}
          {g.scenarioList.length > 0 && (
            <div className="nx-ideas">
              {g.scenarioList.map((s, i) => <ScenarioCard key={s.id} s={s} n={i + 1} onStatus={(status) => call(`/scenarios/${s.id}/status`, { status })} show={show} />)}
            </div>
          )}
          {g.writing && <div className="nx-gen" role="status"><span className="spin" />ИИ пишет {g.want} {scenariosWord(g.want)}, обычно несколько минут. Можно уйти с экрана.</div>}
        </section>
      ))}
    </>
  );
}
