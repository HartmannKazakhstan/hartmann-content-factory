// Настройки (тикет 26) по образцу prototypes/design/settings-dark.html: меню разделов слева, справа содержимое,
// внизу полоса «Есть несохранённые изменения». Операторы и «Мои уведомления» сохраняются сразу.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  DELETE_AFTER,
  IDEAS_EVERY,
  IDEAS_FRESH,
  LANG_LABEL,
  LIMITS,
  METHODS,
  METHOD_LABEL,
  MODEL_CHOICES,
  MODEL_NOTE,
  MODEL_TASKS,
  MODEL_TASK_IDS,
  CLAUDE_CAP,
  PLATFORM_ABBR,
  PLATFORM_NAMES,
  SECTION_IDS,
  VIRAL_FACTORS,
  WEEKDAYS,
  changeText,
  diffSection,
  normalizeSection,
  normalizeTime,
  SCRAPERS,
  searchQueries,
  type Change,
  type IdeasSettings,
  type Lang,
  type ModelSettings,
  type PlatformSettings,
  type SectionId,
  type Settings as S,
  type Topic,
} from "../../src/domain/settings.ts";
import { PLATFORMS, type Platform } from "../../src/domain/types.ts";
import { icons } from "../icons.tsx";
import { ApiError, ErrorMsg, Seg, api, fmtTime, useApi, useToast } from "../lib.tsx";
import type { DigestView } from "../../src/services/digests.ts";
import type { StatsView } from "../../src/services/stats.ts";
import type { BackupView } from "../../src/services/backup.ts";
import { People } from "./admin.tsx";
import { ScenarioCard } from "./ideas.tsx";
import { Header } from "./shell.tsx";

type MenuId = "platforms" | "ops" | "report" | "ideas" | "models" | "notify" | "storage";
const MENU: [MenuId, string, ReactNode][] = [
  ["platforms", "Площадки", icons.videos],
  ["ops", "Операторы", icons.people],
  ["report", "Отчёт аналитики", icons.reports],
  ["ideas", "Подборка идей", icons.ideas],
  ["models", "Модели ИИ", icons.spark],
  ["notify", "Мои уведомления", icons.bell],
  ["storage", "Хранение и копии", icons.disk],
];
const SECTION_TITLE: Record<SectionId, string> = {
  platforms: "Площадки", report: "Отчёт аналитики", ideas: "Подборка идей", models: "Модели ИИ", storage: "Хранение и копии",
};

type Admin = { id: number; name: string; telegramLinked: boolean };
type ClaudeView = { monthLabel: string; spentUsd: number; capUsd: number; requests: number; capped: boolean; fallback: string; warnAt: number };
type Loaded = { settings: S; admins: Admin[]; disk: { freeGb: number; totalGb: number } | null; backup: BackupView; claude?: ClaudeView; stats?: StatsView };

/** Черновик: поля ввода могут временно хранить текст (хештеги, числа) — сервер приводит их к виду при сохранении. */
type Draft = S;
const clone = <X,>(x: X): X => JSON.parse(JSON.stringify(x));

/** Что изменено в черновике и есть ли ошибки — для полосы внизу. */
function pending(saved: S, draft: Draft, people: Record<number, string>) {
  const changes: Change[] = [];
  const errors: string[] = [];
  for (const id of SECTION_IDS) {
    if (JSON.stringify(saved[id]) === JSON.stringify(draft[id])) continue;
    try {
      const norm = normalizeSection(id, draft[id], { adminIds: Object.keys(people).map(Number) });
      changes.push(...diffSection(id, saved[id], norm, { people }));
    } catch (e) {
      errors.push((e as Error).message);
      changes.push({ section: id, label: SECTION_TITLE[id], from: "", to: "" });
    }
  }
  return { changes, errors };
}

export function Settings({ path, go }: { path: string; go: (to: string) => void }) {
  const sec = (MENU.find(([id]) => path.startsWith(`/settings/${id}`))?.[0] ?? "platforms") as MenuId;
  const { data, error, reload } = useApi<Loaded>("/settings");
  const [saved, setSaved] = useState<S | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, show] = useToast();

  useEffect(() => {
    if (data) {
      setSaved(data.settings);
      setDraft(clone(data.settings));
    }
  }, [data]);

  const people = useMemo(() => Object.fromEntries((data?.admins ?? []).map((a) => [a.id, a.name])), [data]);
  const { changes, errors } = useMemo(
    () => (saved && draft ? pending(saved, draft, people) : { changes: [], errors: [] }),
    [saved, draft, people],
  );
  const dirty = changes.length > 0;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [dirty]);

  // В узком окне меню — лента вбок: показываем выбранный раздел.
  useEffect(() => {
    document.querySelector(".menu button.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [sec]);

  const set = <K extends SectionId>(id: K, fn: (v: S[K]) => S[K]) => setDraft((d) => (d ? { ...d, [id]: fn(clone(d[id])) } : d));

  const save = async () => {
    if (!saved || !draft) return;
    setBusy(true);
    setErr(null);
    try {
      const body: Partial<S> = {};
      for (const id of SECTION_IDS) if (JSON.stringify(saved[id]) !== JSON.stringify(draft[id])) (body as any)[id] = draft[id];
      const r = await api<Loaded & { changes: number }>("/settings", { settings: body });
      setSaved(r.settings);
      setDraft(clone(r.settings));
      show(r.changes ? `Сохранено изменений: ${r.changes} · записано в Журнал действий` : "Изменений нет");
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Сервер не отвечает");
    } finally {
      setBusy(false);
    }
  };

  const shown = changes.slice(0, 2).map((c) => c.label).join(", ");
  return (
    <main>
      <Header title="Настройки" sub="Всё поведение сервиса меняется здесь. Изменения пишутся в Журнал действий." />
      <div className="layout">
        <div className="card menu">
          {MENU.map(([id, title, icon], i) => (
            <span key={id} style={{ display: "contents" }}>
              {i === 5 && <hr />}
              <button className={id === sec ? "on" : ""} onClick={() => go(`/settings/${id}`)}>
                {icon}
                {title}
              </button>
            </span>
          ))}
        </div>
        <div className="stack" style={{ gap: 24, minWidth: 0 }}>
          <ErrorMsg error={error} />
          {sec === "ops" && <People />}
          {sec === "notify" && <MyNotify />}
          {draft && data && sec === "platforms" && <Platforms value={draft.platforms} set={(fn) => set("platforms", fn)} />}
          {draft && sec === "report" && <Report value={draft.report} set={(fn) => set("report", fn)} stats={data?.stats} />}
          {draft && sec === "ideas" && <Ideas value={draft.ideas} set={(fn) => set("ideas", fn)} dirty={dirty} />}
          {draft && sec === "models" && <Models value={draft.models} set={(fn) => set("models", fn)} claude={data?.claude} />}
          {draft && data && sec === "storage" && <Storage value={draft.storage} set={(fn) => set("storage", fn)} admins={data.admins} disk={data.disk} backup={data.backup} />}
          {!data && !error && sec !== "ops" && sec !== "notify" && <div className="dim">Загрузка…</div>}

          {dirty && (
            <div className="savebar">
              <div className="what">
                Есть несохранённые изменения: <b>{shown}</b>
                {changes.length > 2 && <> и ещё {changes.length - 2}</>}
                {errors.length > 0 && <div className="bad">{errors[0]}</div>}
                {err && <div className="bad">{err}</div>}
              </div>
              <div className="btns">
                <button className="btn" disabled={busy} onClick={() => { setDraft(clone(saved!)); setErr(null); }}>Отменить</button>
                <button className="btn p" disabled={busy || errors.length > 0} title={changes.map((c) => (c.from || c.to ? changeText(c) : c.label)).join("\n")} onClick={save}>
                  {busy ? "Сохраняю…" : "Сохранить"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {toast}
    </main>
  );
}

// ---------- мелочи

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`tg ${on ? "on" : ""}`} onClick={() => onChange(!on)} />;
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label>{label}{hint && <em>{hint}</em>}</label>
      {children}
    </div>
  );
}

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="row">
      <div className="k"><b>{title}</b>{hint && <span>{hint}</span>}</div>
      <div className="v">{children}</div>
    </div>
  );
}

function TimeInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return <input type="time" className="num time" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />;
}

/** Слоты плашками: «+ Добавить» открывает поле времени. */
function Slots({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [adding, setAdding] = useState<string | null>(null);
  const add = () => {
    try {
      const t = normalizeTime(adding ?? "");
      onChange([...new Set([...value, t])].sort());
      setAdding(null);
    } catch {
      /* пустое или неполное время — просто ждём */
    }
  };
  return (
    <div className="chips">
      {value.map((s) => (
        <span className="chip num" key={s}>{s}<button type="button" aria-label={`Убрать ${s}`} onClick={() => onChange(value.filter((x) => x !== s))}>×</button></span>
      ))}
      {adding === null ? (
        value.length < LIMITS.slots && <button type="button" className="chip add" onClick={() => setAdding("12:00")}>+ Добавить</button>
      ) : (
        <span className="chip edit">
          <input type="time" className="num time" autoFocus value={adding} onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          <button type="button" className="btn sm p" onClick={add}>OK</button>
          <button type="button" aria-label="Отмена" onClick={() => setAdding(null)}>×</button>
        </span>
      )}
      {value.length === 0 && adding === null && <span className="dim" style={{ alignSelf: "center", fontSize: 12 }}>нет Слотов — выходит сразу</span>}
    </div>
  );
}

// ---------- Площадки

type Conn = {
  status: "connected" | "expired" | "disconnected";
  account: string;
  expiresAt: string | null;
  expiring: boolean;
  autoRenew: boolean;
  connectedAt: string | null;
  connectedBy: string;
  problem: string | null;
  kind: "oauth" | "channel" | "buffer";
  keysOk: boolean;
  keysGroup: string;
  waiting: number;
};
type Conns = Record<Platform, Conn>;

const fmtDay = (iso: string) => new Date(new Date(iso).getTime() + 5 * 3600_000).toISOString().slice(0, 10).split("-").reverse().join(".");

/** Ярлык Площадки в списке: подключена, доступ истёк, не подключена, выключена. */
function connLabel(c: Conn | undefined, enabled: boolean): [string, string] {
  if (!enabled) return ["off", "выключена"];
  if (!c) return ["off", "…"];
  if (c.status === "expired") return ["er", "доступ истёк"];
  if (c.status !== "connected") return ["wt", "не подключена"];
  if (c.expiring) return ["wt", "доступ истекает"];
  return ["ok", c.kind === "buffer" ? "через Buffer" : c.kind === "channel" ? "бот в канале" : "подключено"];
}

/** Подключение Площадки (тикет 30): вход в аккаунт, канал Telegram, канал TikTok в Buffer. Только Админ. */
function Connection({ platform, c, onChanged }: { platform: Platform; c: Conn | undefined; onChanged: (c: Conns, msg?: string) => void }) {
  const name = PLATFORM_NAMES[platform];
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [channel, setChannel] = useState("@");
  const [choose, setChoose] = useState<{ id: string; name: string }[] | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  useEffect(() => { setErr(null); setChoose(null); setConfirmOff(false); }, [platform]);
  if (!c) return <div className="conn"><div className="k"><span>Загрузка…</span></div></div>;

  const connect = async (body: object = {}) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ url?: string; done?: boolean; choose?: { id: string; name: string }[]; connections: Conns }>(`/platforms/${platform}/connect`, body);
      if (r.url) return location.assign(r.url); // вход на Площадке, вернёт на /oauth/…/callback
      if (r.choose) return setChoose(r.choose);
      setChoose(null);
      onChanged(r.connections, `${name} подключена`);
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  const off = async () => {
    setBusy(true);
    try {
      const r = await api<{ connections: Conns }>(`/platforms/${platform}/disconnect`, {});
      setConfirmOff(false);
      onChanged(r.connections, `${name} отключена`);
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const on = c.status === "connected";
  const meta = platform === "facebook" || platform === "instagram";
  const title = on ? `Подключено${c.account ? `: ${c.account}` : ""}`
    : c.status === "expired" ? `Доступ истёк${c.expiresAt ? ` ${fmtDay(c.expiresAt)}` : ""}` : "Не подключена";
  const hint = on
    ? c.expiresAt
      ? c.expiring ? `доступ истекает ${fmtDay(c.expiresAt)} — нажмите «Переподключить»` : `доступ продлевается сам · до ${fmtDay(c.expiresAt)}`
      : c.kind === "channel" ? "бот публикует в канал и правит подписи" : c.kind === "buffer" ? "TikTok публикуется через Buffer" : "доступ бессрочный"
    : c.waiting ? `Публикации ждут подключения (${c.waiting}) и выйдут сами` : c.problem ?? (c.kind === "channel" ? "Бот должен быть админом канала с правом публикации и правки" : c.kind === "buffer" ? "Канал TikTok подключите в Buffer, токен Buffer — на экране «Ключи»" : meta ? "Один вход Meta подключает и Facebook, и Instagram" : `Вход в аккаунт ${name}`);
  const action = c.kind === "channel"
    ? null
    : <button type="button" className={`btn sm ${on && !c.expiring ? "" : "p"}`} disabled={busy || !c.keysOk} onClick={() => connect()}>{on ? "Переподключить" : `Подключить ${name}`}</button>;
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className={`conn ${on && !c.expiring ? "" : "wt"}`}>
        <div className="k"><b>{title}</b><span>{hint}</span></div>
        {action}
        {on && (confirmOff
          ? <><button type="button" className="btn sm" onClick={() => setConfirmOff(false)}>Нет</button><button type="button" className="btn sm r" disabled={busy} onClick={off}>Да, отключить</button></>
          : <button type="button" className="btn sm r" onClick={() => setConfirmOff(true)}>Отключить</button>)}
      </div>
      {on && c.problem && <div className="msg warn">{c.problem}</div>}
      {!c.keysOk && <div className="msg warn">Сначала введите ключи «{c.keysGroup}» на экране «Ключи».</div>}
      {c.kind === "channel" && (
        <div className="conn-form">
          <input type="text" aria-label="Канал" value={channel} placeholder="@hartmann_content" onChange={(e) => setChannel(e.target.value.trim())} />
          <button type="button" className={`btn sm ${on ? "" : "p"}`} disabled={busy || !c.keysOk || channel.length < 3} onClick={() => connect({ channel })}>{on ? "Сменить канал" : "Подключить канал"}</button>
        </div>
      )}
      {choose && (
        <div className="conn-form">
          <span className="dim">В Buffer несколько каналов TikTok:</span>
          {choose.map((x) => <button type="button" key={x.id} className="btn sm" disabled={busy} onClick={() => connect({ channelId: x.id })}>{x.name || x.id}</button>)}
        </div>
      )}
      <ErrorMsg error={err} />
    </div>
  );
}

function Platforms({ value, set }: { value: S["platforms"]; set: (fn: (v: S["platforms"]) => S["platforms"]) => void }) {
  const [cur, setCur] = useState<Platform>(() => {
    const q = new URLSearchParams(location.search);
    const hint = `${q.get("p") ?? ""} ${q.get("connected") ?? ""}`;
    return PLATFORMS.find((p) => hint.includes(PLATFORM_NAMES[p])) ?? "instagram";
  });
  const p = value[cur];
  const upd = (patch: Partial<PlatformSettings>) => set((v) => ({ ...v, [cur]: { ...v[cur], ...patch } }));
  const name = PLATFORM_NAMES[cur];
  const hashtags = Array.isArray(p.hashtags) ? p.hashtags.join(" ") : (p.hashtags as unknown as string);
  const conns = useApi<{ connections: Conns }>("/platforms");
  const [local, setLocal] = useState<Conns | null>(null);
  const [toast, show] = useToast();
  // Вернулись со входа на Площадке: ?connected=… или ?error=…
  const [back] = useState(() => {
    const q = new URLSearchParams(location.search);
    const r = { ok: q.get("connected"), error: q.get("error") };
    if (r.ok || r.error || q.has("p")) history.replaceState(null, "", location.pathname);
    return r;
  });
  useEffect(() => { if (back.ok) show(`Подключено: ${back.ok}`); }, [back, show]);
  const all = local ?? conns.data?.connections ?? null;
  return (
    <>
      <section className="card">
        <div className="lbl"><i />Площадки</div>
        <div className="plist">
          {PLATFORMS.map((id) => (
            <button type="button" key={id} className={`pc ${id === cur ? "on" : ""}`} onClick={() => setCur(id)}>
              <span className="top"><span className="ico">{PLATFORM_ABBR[id]}</span><b>{PLATFORM_NAMES[id]}</b></span>
              {(() => { const [k, t] = connLabel(all?.[id], value[id].enabled); return <span className={`st ${k}`}>{t}</span>; })()}
              <span className="slots num">{value[id].slots.length ? value[id].slots.join(" · ") : "без Слотов"}</span>
            </button>
          ))}
        </div>
      </section>
      <section className="card stack" style={{ gap: 24 }}>
        <div className="head-row">
          <div>
            <h2>{name}</h2>
            <div className="desc">Как публикуем на эту Площадку и что добавляем к текстам</div>
          </div>
          <span className="sp" />
          <span className="tgl">
            <span className="dim">{p.enabled ? "Включена" : "Выключена"}</span>
            <Toggle on={p.enabled} label={`Включить ${name}`} onChange={(enabled) => upd({ enabled })} />
          </span>
        </div>
        {back.error && <div className="msg err">Не подключено: {back.error}</div>}
        <ErrorMsg error={conns.error} />
        <Connection platform={cur} c={all?.[cur]} onChanged={(c, msg) => { setLocal(c); if (msg) show(msg); }} />
        {!p.enabled && <div className="msg warn">Выключенную Площадку бот не предлагает Операторам, на неё ничего не публикуется.</div>}
        <div className="g2">
          <Field label="Слоты выхода" hint="время по Астане"><Slots value={p.slots} onChange={(slots) => upd({ slots })} /></Field>
          <Field label="Язык текстов" hint={cur === "youtube" && p.language === "both" ? "заголовок RU, описание на двух" : undefined}>
            <Seg<Lang> value={p.language} onChange={(language) => upd({ language })} options={(["ru", "kz", "both"] as Lang[]).map((l) => [l, LANG_LABEL[l]])} />
          </Field>
        </div>
        <Field label="Инструкция для ИИ" hint={`тон, длина, что упоминать · ${p.instruction.length}/${LIMITS.instruction}`}>
          <textarea value={p.instruction} maxLength={LIMITS.instruction} onChange={(e) => upd({ instruction: e.target.value })} />
        </Field>
        <div className="g2">
          <Field label="Постоянные хештеги" hint="добавляются всегда">
            <input type="text" value={hashtags} placeholder="#hartmannkz #оборудованиедляавтосервиса" onChange={(e) => upd({ hashtags: e.target.value as unknown as string[] })} />
          </Field>
          <Field label="Постоянная подпись" hint="в конце, без ИИ">
            <input type="text" value={p.signature} maxLength={LIMITS.signature} placeholder="Hartmann Kazakhstan · +7 7xx xxx xx xx" onChange={(e) => upd({ signature: e.target.value })} />
          </Field>
        </div>
        <Field label="Как публикуем">
          <div className="seg">
            {(["direct", "buffer"] as const).map((m) => (
              <button key={m} type="button" className={p.method === m ? "on" : ""} disabled={!METHODS[cur].includes(m)} onClick={() => upd({ method: m })}>
                {METHOD_LABEL[cur][m]}
              </button>
            ))}
          </div>
        </Field>
      </section>
      {toast}
    </>
  );
}

// ---------- Отчёт аналитики

function Report({ value: r, set, stats }: { value: S["report"]; set: (fn: (v: S["report"]) => S["report"]) => void; stats?: StatsView }) {
  return (
    <>
    <section className="card">
      <h2>Отчёт аналитики</h2>
      <div className="desc">Три вида Отчёта, у каждого свой выключатель и время. Сводка приходит Админам в ленту Уведомлений и в Telegram.</div>
      <div style={{ marginTop: 12 }}>
        <Row title="Дневной" hint="каждое утро, описывает позавчера">
          <TimeInput label="Время дневного" value={r.daily.time} onChange={(time) => set((v) => ({ ...v, daily: { ...v.daily, time } }))} />
          <Toggle label="Дневной Отчёт" on={r.daily.enabled} onChange={(enabled) => set((v) => ({ ...v, daily: { ...v.daily, enabled } }))} />
        </Row>
        <Row title="Недельный" hint="прошлая неделя против позапрошлой">
          <select aria-label="День недели" value={r.weekly.weekday} onChange={(e) => set((v) => ({ ...v, weekly: { ...v.weekly, weekday: Number(e.target.value) } }))}>
            {WEEKDAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
          </select>
          <TimeInput label="Время недельного" value={r.weekly.time} onChange={(time) => set((v) => ({ ...v, weekly: { ...v.weekly, time } }))} />
          <Toggle label="Недельный Отчёт" on={r.weekly.enabled} onChange={(enabled) => set((v) => ({ ...v, weekly: { ...v.weekly, enabled } }))} />
        </Row>
        <Row title="Месячный" hint="3-го числа, прошлый месяц">
          <TimeInput label="Время месячного" value={r.monthly.time} onChange={(time) => set((v) => ({ ...v, monthly: { ...v.monthly, time } }))} />
          <Toggle label="Месячный Отчёт" on={r.monthly.enabled} onChange={(enabled) => set((v) => ({ ...v, monthly: { ...v.monthly, enabled } }))} />
        </Row>
        <Row title="Порог «Залетело»" hint="во сколько раз просмотры выше обычного (медиана 20 Публикаций)">
          <Seg<string> value={String(r.viralFactor)} onChange={(x) => set((v) => ({ ...v, viralFactor: Number(x) }))}
            options={VIRAL_FACTORS.map((f) => [String(f), `×${String(f).replace(".", ",")}`])} />
        </Row>
      </div>
    </section>
    <section className="card">
      <h2>Сбор цифр</h2>
      <div className="desc">Каждую ночь после {stats?.at ?? "05:00"} по Астане сервис снимает цифры Площадок и вышедших Публикаций. Хранятся бессрочно.</div>
      <div style={{ marginTop: 12 }}>
        <Row title="Собирать каждую ночь" hint="выключено — за эти дни Отчёта не будет">
          <Toggle label="Собирать каждую ночь" on={r.collect} onChange={(collect) => set((v) => ({ ...v, collect }))} />
        </Row>
        <Row title="Подписчики TikTok через Apify" hint="платно: около $0,003 в сутки, меньше $0,10 в месяц">
          <Toggle label="Подписчики TikTok через Apify" on={r.tiktokFollowers} onChange={(tiktokFollowers) => set((v) => ({ ...v, tiktokFollowers }))} />
        </Row>
      </div>
      {stats && <Nights stats={stats} />}
    </section>
    </>
  );
}

const NIGHT = { ok: "снято", partial: "не всё", error: "ошибка", running: "идёт…" } as const;

/** Последние 4 ночи по Площадкам: снято или нет, сколько Публикаций, что не так. */
function Nights({ stats }: { stats: StatsView }) {
  const rows = stats.rows.filter((x) => x.connected || x.followers !== null);
  const short = (d: string) => d.slice(5).split("-").reverse().join(".");
  const problems = rows.flatMap((x) => {
    const n = x.nights[stats.days[0]!];
    return n?.error ? [`${PLATFORM_NAMES[x.platform]}: ${n.error}`] : [];
  });
  return (
    <>
      <div className="nights">
        <table>
          <thead><tr><th>Площадка</th><th>Подписчики</th>{stats.days.map((d) => <th key={d}>{short(d)}</th>)}</tr></thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.platform}>
                <td>{PLATFORM_NAMES[x.platform]}{!x.connected && <small> не подключена</small>}</td>
                <td>{x.followers === null ? "—" : x.followers.toLocaleString("ru-RU")}</td>
                {stats.days.map((d) => {
                  const n = x.nights[d];
                  return <td key={d} className={n ? `n-${n.status}` : ""}>{n ? NIGHT[n.status] : "—"}{n && n.posts > 0 && <small> · {n.posts} публ.</small>}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {problems.map((p) => <div key={p} className="desc">⚠️ {p}</div>)}
    </>
  );
}

// ---------- Подборка идей

function Ideas({ value: s, set, dirty }: { value: IdeasSettings; set: (fn: (v: IdeasSettings) => IdeasSettings) => void; dirty: boolean }) {
  const [adding, setAdding] = useState<Topic | null>(null);
  const up = (patch: Partial<IdeasSettings>) => set((v) => ({ ...v, ...patch }));
  const upTopic = (id: string, patch: Partial<Topic>) => set((v) => ({ ...v, topics: v.topics.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  const queries = searchQueries(s.topics);
  const num = (k: keyof IdeasSettings) => ({
    value: String(s[k]),
    inputMode: "numeric" as const,
    onChange: (e: { target: { value: string } }) => up({ [k]: e.target.value } as Partial<IdeasSettings>),
  });
  const addTopic = () => {
    if (!adding?.name.trim()) return;
    const t = { ...adding, name: adding.name.trim(), ru: adding.ru.trim() || adding.name.trim(), id: `t${Date.now().toString(36)}` };
    set((v) => ({ ...v, topics: [...v.topics, t] }));
    setAdding(null);
  };
  return (
    <>
    <section className="card stack" style={{ gap: 24 }}>
      <div className="head-row">
        <div>
          <h2>Подборка идей</h2>
          <div className="desc">Чужие ролики по Темам, которые выстрелили, и сценарии для нас. Выпуск выходит сам по расписанию, сводка приходит Админам в Telegram.</div>
        </div>
        <span className="sp" />
        <Toggle label="Подборка идей" on={s.enabled} onChange={(enabled) => up({ enabled })} />
      </div>
      <div className="g2">
        <Field label="Как часто" hint="раз в">
          <Seg<string> value={String(s.everyDays)} onChange={(x) => up({ everyDays: Number(x) })}
            options={IDEAS_EVERY.map((d) => [String(d), d === 7 ? "неделю" : `${d} дня`])} />
        </Field>
        <Field label="Время"><TimeInput label="Время Подборки" value={s.time} onChange={(time) => up({ time })} /></Field>
      </div>
      <div className="g2">
        <Field label="Свежесть роликов" hint="вышли не раньше">
          <Seg<string> value={String(s.freshDays)} onChange={(x) => up({ freshDays: Number(x) })} options={IDEAS_FRESH.map((d) => [String(d), `${d} дней`])} />
        </Field>
        <Field label="Минимум просмотров"><input type="text" className="num" style={{ width: 140 }} {...num("minViews")} /></Field>
      </div>
      <Field label="Темы" hint="нажмите, чтобы выключить на время">
        <div className="chips">
          {s.topics.map((t) => (
            <span key={t.id} className={`chip ${t.enabled ? "" : "off"}`}>
              <span className="tap" role="button" tabIndex={0} title={t.enabled ? "Выключить на время" : "Включить"}
                onClick={() => upTopic(t.id, { enabled: !t.enabled })} onKeyDown={(e) => e.key === "Enter" && upTopic(t.id, { enabled: !t.enabled })}>{t.name}</span>
              <button type="button" aria-label={`Удалить Тему ${t.name}`} onClick={() => set((v) => ({ ...v, topics: v.topics.filter((x) => x.id !== t.id) }))}>×</button>
            </span>
          ))}
          {!adding && s.topics.length < LIMITS.topics && (
            <button type="button" className="chip add" onClick={() => setAdding({ id: "", name: "", phrases: [], ru: "", kz: "", en: "", tags: [], enabled: true })}>+ Тема</button>
          )}
        </div>
      </Field>
      {adding && (
        <div className="topic-new">
          <input type="text" autoFocus placeholder="Название Темы, например «чип-тюнинг»" value={adding.name} maxLength={LIMITS.topicName}
            onChange={(e) => setAdding({ ...adding, name: e.target.value })} onKeyDown={(e) => e.key === "Enter" && addTopic()} />
          <button type="button" className="btn p" onClick={addTopic} disabled={!adding.name.trim()}>Добавить</button>
          <button type="button" className="btn" onClick={() => setAdding(null)}>Отмена</button>
        </div>
      )}
      <Field label="Фразы, слова поиска и хештеги" hint={`${queries} из ${s.maxQueries} во включённых Темах · за выпуск спрашиваем часть, остальное — по очереди в следующих`}>
        <div className="topics">
          <div className="th"><span>Тема</span><span>RU</span><span>KZ</span><span>EN</span></div>
          {s.topics.map((t) => (
            <div className={`tr ${t.enabled ? "" : "off"}`} key={t.id}>
              <input type="text" aria-label="Название" title={t.name} value={t.name} maxLength={LIMITS.topicName} onChange={(e) => upTopic(t.id, { name: e.target.value })} />
              {(["ru", "kz", "en"] as const).map((l) => (
                <input key={l} type="text" aria-label={`${t.name} ${l.toUpperCase()}`} placeholder={l.toUpperCase()} value={t[l]} maxLength={LIMITS.word}
                  onChange={(e) => upTopic(t.id, { [l]: e.target.value })} />
              ))}
              {/* Пока человек печатает — просто строка; к виду «#тег» приводит сервер при сохранении. */}
              <input type="text" className="wide" aria-label={`${t.name} фразы`} placeholder={`фразы через запятую, до ${LIMITS.topicPhrases} — ищем первыми`} value={Array.isArray(t.phrases) ? t.phrases.join(", ") : (t.phrases as string)}
                onChange={(e) => upTopic(t.id, { phrases: e.target.value as unknown as string[] })} />
              <textarea className="wide" rows={3} aria-label={`${t.name} хештеги`} placeholder={`#хештеги, до ${LIMITS.topicTags}`} value={Array.isArray(t.tags) ? t.tags.join(" ") : (t.tags as string)}
                onChange={(e) => upTopic(t.id, { tags: e.target.value as unknown as string[] })} />
            </div>
          ))}
        </div>
      </Field>
      <details className="more">
        <summary>Дополнительно: отбор и сборщики</summary>
        <div className="g2" style={{ marginTop: 16 }}>
          <Field label="Максимальная длина ролика" hint="секунд"><input type="text" className="num" {...num("maxDurationSec")} /></Field>
          <Field label="Роликов на Тему в выпуске"><input type="text" className="num" {...num("perTopic")} /></Field>
          <Field label="Роликов в выпуске, не больше"><input type="text" className="num" {...num("maxPerDigest")} /></Field>
          <Field label="Роликов на один запрос" hint="фраза, слово или хештег"><input type="text" className="num" {...num("perWord")} /></Field>
          <Field label="Фраз, слов и хештегов всего, не больше"><input type="text" className="num" {...num("maxQueries")} /></Field>
        </div>
        {(["Tiktok", "Instagram"] as const).map((p) => {
          const id = p === "Tiktok" ? "tiktok" : "instagram";
          const name = PLATFORM_NAMES[id];
          return (
            <div key={p} className="stack" style={{ gap: 12, marginTop: 16 }}>
              <Row title={`Собирать ${name}`} hint="выключено — его места в выпуске займут остальные">
                <Toggle label={`Собирать ${name}`} on={s[id]} onChange={(v) => up({ [id]: v })} />
              </Row>
              {s[id] && (
                <div className="g2">
                  <Field label={`Сборщик ${name}`} hint="сервис Apify">
                    <select value={s[`actor${p}`]} aria-label={`Сборщик ${name}`} onChange={(e) => up({ [`actor${p}`]: e.target.value })}>
                      {Object.entries(SCRAPERS[id]).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                    </select>
                  </Field>
                  <Field label="Запросов на выпуск" hint={s[`actor${p}`].startsWith("seemuapps/") ? "бесплатно до 5: один запуск" : "остальные слова — в следующих выпусках"}><input type="text" className="num" {...num(`queries${p}`)} /></Field>
                  <Field label="Роликов за один запуск" hint={`бесплатно до ${id === "tiktok" ? 100 : 50}`}><input type="text" className="num" {...num(`runItems${p}`)} /></Field>
                  <Field label="Предел суммы запуска" hint="$"><input type="text" className="num" {...num(`runCap${p}Usd`)} /></Field>
                </div>
              )}
            </div>
          );
        })}
        <div className="stack" style={{ gap: 12, marginTop: 16 }}>
          <Row title="Собирать YouTube" hint="Shorts и ролики до 3 минут, бесплатно, без расшифровки">
            <Toggle label="Собирать YouTube" on={s.youtube} onChange={(youtube) => up({ youtube })} />
          </Row>
          {s.youtube && (
            <div className="g2">
              <Field label="Поисков на выпуск" hint="Google даёт 100 в сутки"><input type="text" className="num" {...num("queriesYoutube")} /></Field>
            </div>
          )}
        </div>
        {s.instagram && (
          <Row title="Хештеги в Instagram" hint="выключите, если сборщик по хештегам ничего не находит">
            <Toggle label="Хештеги в Instagram" on={s.instagramTags} onChange={(instagramTags) => up({ instagramTags })} />
          </Row>
        )}
        <Row title="Общие хештеги: только про авто" hint="ролик по #pov, #скетч, #алматы берём, если в подписи есть слова про авто или сервис">
          <Toggle label="Общие хештеги: только про авто" on={s.autoOnly} onChange={(autoOnly) => up({ autoOnly })} />
        </Row>
      </details>
    </section>
    <LastDigest dirty={dirty} />
    </>
  );
}

const count = (n: number) => n.toLocaleString("ru-RU");
const SOURCE_STATUS = { ok: "собран", partial: "собран не полностью", failed: "не собран", off: "выключен" } as const;

/** Последний выпуск Подборки (тикеты 40, 41): ролики, причины, Сценарии. Сбор стоит денег — сначала показываем цену. */
function LastDigest({ dirty }: { dirty: boolean }) {
  const { data, error, reload } = useApi<DigestView>("/digests/last");
  const [ask, setAsk] = useState<"collect" | "more" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toast, show] = useToast();
  const d = data?.digest;
  const busy = d?.status === "queued" || d?.status === "running";
  const writing = !!d?.ideas.writing;
  useEffect(() => {
    if (!busy && !writing) return;
    const t = setInterval(reload, 5000);
    return () => clearInterval(t);
  }, [busy, writing, reload]);
  // Цена зависит от настроек: после сохранения спрашиваем заново.
  useEffect(() => { if (!dirty) reload(); }, [dirty, reload]);
  const call = async (path: string, body: unknown = {}) => {
    setAsk(null);
    setErr(null);
    try {
      await api(path, body);
      reload();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Сервер не отвечает");
    }
  };
  return (
    <section className="card stack" style={{ gap: 16 }}>
      <div className="head-row">
        <div>
          <h2>Последний выпуск</h2>
          <div className="desc">
            {data && (data.nextAt ? `Следующий по расписанию: ${fmtTime(data.nextAt)}. ` : "Расписание выключено. ")}
            «Собрать сейчас» делает внеочередной выпуск, не чаще раза в сутки{data?.manualUsed ? ": сегодня уже собирали" : ""}.
          </div>
        </div>
        <span className="sp" />
        {data && !ask && <button type="button" className="btn p" disabled={busy || dirty || data.manualUsed} onClick={() => setAsk("collect")}>{busy ? "Собирается…" : "Собрать сейчас"}</button>}
      </div>
      <ErrorMsg error={error ?? err} />
      {dirty && <div className="desc">Сначала сохраните изменения.</div>}
      {ask === "collect" && data && (
        <div className="stack" style={{ gap: 12 }}>
          <div>
            Apify спишет около <b>{usd(data.cost.usd)}</b> из бесплатных $5 в месяц, не больше {usd(data.cost.maxUsd)}. Ещё до $0,05 расшифровка в OpenAI и примерно {usd(data.cost.claudeUsd)} разбор и Сценарии Claude, в пределах потолка расходов.
          </div>
          <div className="btns">
            <button type="button" className="btn p" onClick={() => call("/digests")}>Собрать</button>{" "}
            <button type="button" className="btn" onClick={() => setAsk(null)}>Отмена</button>
          </div>
        </div>
      )}
      {toast}
      {busy && <div className="desc">Обычно занимает несколько минут. Страницу можно закрыть.</div>}
      {d && !busy && (
        <>
          <div className="desc">
            Выпуск №{d.id} · {fmtTime(d.finishedAt)}
            {d.apifyUsd !== null && <> · списано {usd(d.apifyUsd)}</>}
            {d.credit && <> · Apify за месяц: {usd(d.credit.usedUsd)} из {usd(d.credit.maxUsd)}</>}
          </div>
          {d.notes.map((n) => <div key={n}>{n}</div>)}
          {d.sources.length === 0 && d.error && <div>⚠️ {d.error}</div>}
          {d.sources.map((r) => (
            <div key={r.source} className="desc">
              {r.name}: {SOURCE_STATUS[r.status]}
              {r.status !== "off" && <> · запросов {r.queries} · получено {r.received} · прошло порог {r.hits}</>}
              {r.error && <> · {r.error}</>}
            </div>
          ))}
          {d.status === "collected" && d.topics.map((t) => (
            <div key={t.name} className="stack" style={{ gap: 8 }}>
              <b>{t.name}</b>
              {t.videos.length === 0 && <div className="desc">свежих хитов нет</div>}
              {t.videos.map((v) => (
                <div key={v.id} style={{ overflowWrap: "anywhere" }}>
                  <a href={v.url} target="_blank" rel="noreferrer noopener">{v.caption.split("\n")[0]!.slice(0, 120) || "без подписи"}</a>
                  <div className="desc">
                    {v.source} · {v.author} · {count(v.views)} просмотров · {count(v.viewsPerDay)} в сутки · {Math.round(v.durationSec)} с · вышел {fmtTime(v.publishedAt)} · найден по «{v.query}»
                  </div>
                  {v.reasons.length > 0 && <div style={{ marginTop: 4 }}>Почему выстрелил: {v.reasons.join(" ")}</div>}
                  {v.transcript ? <details className="more" style={{ borderTop: 0, paddingTop: 6 }}><summary>Текст ролика</summary><div className="desc">{v.transcript}</div></details> : <div className="desc">Без текста: {v.transcriptNote}</div>}
                </div>
              ))}
            </div>
          ))}
          {d.status === "collected" && d.topics.some((t) => t.videos.length > 0) && (
            <div>
              <div className="head-row">
                <h2>Идеи для нас</h2>
                <span className="sp" />
                {ask !== "more" && <button type="button" className="btn ai sm" disabled={writing} onClick={() => setAsk("more")}>Ещё идеи</button>}
              </div>
              {ask === "more" && (
                <div className="stack" style={{ gap: 12, marginTop: 12 }}>
                  <div>Claude напишет {d.ideas.want} новых Сценария, это примерно до {usd(data!.cost.claudeUsd)} в пределах потолка расходов.</div>
                  <div className="btns">
                    <button type="button" className="btn p" onClick={() => call(`/digests/${d.id}/more`)}>Написать</button>{" "}
                    <button type="button" className="btn" onClick={() => setAsk(null)}>Отмена</button>
                  </div>
                </div>
              )}
              {d.ideas.lastError && !writing && (
                <div className="msg err" style={{ marginTop: 12 }}>ИИ не дописал выпуск: {d.ideas.lastError}{d.ideas.retry ? ". Через полчаса попробуем ещё раз сами." : ""}</div>
              )}
              {d.ideas.scenarios.length > 0 && (
                <div className="nx-ideas">
                  {d.ideas.scenarios.map((s, i) => <ScenarioCard key={s.id} s={s} n={i + 1} onStatus={(status) => call(`/scenarios/${s.id}/status`, { status })} show={show} />)}
                </div>
              )}
              {writing && <div className="nx-gen" role="status"><span className="spin" />ИИ разбирает ролики и пишет {d.ideas.want} Сценария, обычно несколько минут. Можно уйти с экрана.</div>}
            </div>
          )}
        </>
      )}
    </section>
  );
}

// ---------- Модели ИИ

const usd = (n: number) => `$${n.toFixed(2).replace(".", ",")}`;

function Models({ value, set, claude }: { value: ModelSettings; set: (fn: (v: ModelSettings) => ModelSettings) => void; claude?: ClaudeView }) {
  const [cap, setCap] = useState(String(value.claudeCapUsd));
  useEffect(() => setCap(String(value.claudeCapUsd)), [value.claudeCapUsd]);
  const pct = claude ? Math.min(100, Math.round((claude.spentUsd / Math.max(claude.capUsd, 0.01)) * 100)) : 0;
  const tone = claude?.capped ? "var(--red)" : pct >= 80 ? "var(--orange)" : "var(--lime)";
  return (
    <section className="card">
      <h2>Модели ИИ</h2>
      <div className="desc">Отдельно для каждой задачи, ★ — рекомендуемая. Claude можно выбрать везде, кроме расшифровки.</div>
      <div style={{ marginTop: 16 }}>
        <Row title="Потолок расходов Claude" hint={`долларов в месяц · на 80 % — Уведомление, на 100 % — до конца месяца ${claude?.fallback ?? "claude-sonnet-5-6"}`}>
          <input
            type="text"
            className="num"
            inputMode="numeric"
            aria-label="Потолок расходов Claude"
            style={{ width: 90 }}
            value={cap}
            onChange={(e) => {
              setCap(e.target.value);
              const n = Number(e.target.value.replace(",", "."));
              if (Number.isInteger(n) && n >= CLAUDE_CAP.min && n <= CLAUDE_CAP.max) set((v) => ({ ...v, claudeCapUsd: n }));
            }}
          />
        </Row>
        {claude && (
          <div style={{ margin: "4px 0 8px" }}>
            <div className="desc">
              Потрачено в {claude.monthLabel}: <span className="num" style={{ color: tone }}>{usd(claude.spentUsd)}</span> из {usd(claude.capUsd)} · запросов:{" "}
              <span className="num">{claude.requests}</span>
              {claude.capped && <> · <b style={{ color: "var(--red)" }}>Потолок достигнут — до конца месяца {claude.fallback}</b></>}
            </div>
            <div className="cap-bar" role="meter" aria-label="Расходы Claude за месяц" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
              <i style={{ width: `${pct}%`, background: tone }} />
            </div>
          </div>
        )}
      </div>
      <div style={{ marginTop: 12 }}>
        {MODEL_TASK_IDS.map((k) => (
          <Row key={k} title={MODEL_TASKS[k][0]} hint={MODEL_TASKS[k][1]}>
            <select aria-label={MODEL_TASKS[k][0]} value={value[k]} onChange={(e) => set((v) => ({ ...v, [k]: e.target.value }))}>
              {MODEL_CHOICES[k].map((m, i) => <option key={m} value={m}>{m}{i === 0 ? " ★" : ""}{MODEL_NOTE[m] ? ` — ${MODEL_NOTE[m]}` : ""}</option>)}
            </select>
          </Row>
        ))}
      </div>
      <div className="desc" style={{ marginTop: 12 }}>
        Цены — за 1M токенов (вход / выход). Модели Claude работают с ключом «ИИ · Claude (Anthropic)» на экране «Ключи»;
        расшифровка звука — всегда OpenAI, поэтому ключ OpenAI нужен в любом случае. У Fable 5.2 размышление включено всегда.
      </div>
    </section>
  );
}

// ---------- Хранение и копии

function Storage({ value: s, set, admins, disk, backup: initial }: {
  value: S["storage"]; set: (fn: (v: S["storage"]) => S["storage"]) => void; admins: Admin[]; disk: Loaded["disk"]; backup: BackupView;
}) {
  const first = admins[0];
  const [b, setB] = useState(initial);
  useEffect(() => setB(initial), [initial]);
  const [busy, setBusy] = useState<"now" | "check" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toast, show] = useToast();
  const run = async (what: "now" | "check") => {
    setBusy(what);
    setErr(null);
    try {
      const r = await api<{ result: any; backup: BackupView }>(`/backups/${what}`, {});
      setB(r.backup);
      if (what === "now") show(r.result.ok ? (r.result.telegram === "sent" ? "Копия сделана и отправлена в Telegram" : "Копия сделана, но в Telegram не ушла") : "Копия не сделана");
      else show(r.result.ok ? "Копии в порядке" : "Проверка нашла проблемы");
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Сервер не отвечает");
    } finally {
      setBusy(null);
    }
  };
  const last = b.last;
  const lastLine = b.running
    ? "делается сейчас…"
    : last
      ? `последняя ${fmtTime(last.at)}${last.ok ? "" : " — не сделана"}`
      : "копий ещё не было";
  const problem = last && !b.running ? (!last.ok ? `Последняя копия не сделана: ${last.error}` : !last.telegram ? `Копия на сервере, но в Telegram не ушла: ${last.tgError ?? "—"}` : null) : null;
  return (
    <section className="card">
      <h2>Хранение и копии</h2>
      <div className="desc">
        {disk ? <>На сервере свободно <span className="num" style={{ color: "var(--lime)" }}>{String(disk.freeGb).replace(".", ",")} ГБ</span> из {Math.round(disk.totalGb)}</> : "Свободное место узнать не удалось"}
      </div>
      <div style={{ marginTop: 12 }}>
        <Row title="Удалять файлы Видео" hint="после «Завершено», «Отклонено», «Отозвано»; записи, тексты, ссылки и кадр превью остаются">
          <Seg<string> value={String(s.deleteAfterDays)} onChange={(x) => set((v) => ({ ...v, deleteAfterDays: Number(x) }))}
            options={DELETE_AFTER.map((d) => [String(d), `${d} дней`])} />
        </Row>
        <Row title="Предупредить, когда места мало" hint="Уведомление Админам от мониторинга (проверка раз в 5 минут)">
          <span className="unit">
            <input type="text" inputMode="numeric" className="num" style={{ width: 70 }} aria-label="Порог, ГБ" value={String(s.lowDiskGb)}
              onChange={(e) => set((v) => ({ ...v, lowDiskGb: e.target.value as unknown as number }))} />
            ГБ
          </span>
        </Row>
        <Row title="Наибольший файл Видео" hint="из бота и из панели; не больше 2000 МБ — столько принимает Telegram-канал">
          <span className="unit">
            <input type="text" inputMode="numeric" className="num" style={{ width: 80 }} aria-label="Наибольший файл, МБ" value={String(s.maxUploadMb)}
              onChange={(e) => set((v) => ({ ...v, maxUploadMb: e.target.value as unknown as number }))} />
            МБ
          </span>
        </Row>
        <Row title="Резервная копия"
          hint={`каждую ночь в ${b.nightAt} · ${lastLine} · на сервере ${b.onServer} из 7, в Telegram ${b.inTelegram} из 30`}>
          <button type="button" className="btn sm" disabled={!!busy || b.running} onClick={() => run("now")}>{busy === "now" ? "Делаю…" : "Сделать сейчас"}</button>
        </Row>
        {problem && <div className="msg warn" style={{ margin: "4px 0 8px" }}>{problem}</div>}
        <Row title="Проверка копий"
          hint={`раз в месяц · ${b.check ? `${fmtTime(b.check.at)} — ${b.check.ok ? "цела" : "есть проблемы"}` : "ещё не было"}`}>
          <button type="button" className="btn sm" disabled={!!busy} onClick={() => run("check")}>{busy === "check" ? "Проверяю…" : "Проверить"}</button>
        </Row>
        {b.check && !b.check.ok && <div className="msg warn" style={{ margin: "4px 0 8px" }}>{b.check.detail}</div>}
        <Row title="Куда присылать копии" hint={`личный чат Админа с ботом · сейчас: ${b.recipient ?? "некому"}`}>
          <select aria-label="Кому присылать копии" value={s.backupRecipientId ?? ""}
            onChange={(e) => set((v) => ({ ...v, backupRecipientId: e.target.value ? Number(e.target.value) : null }))}>
            <option value="">Первому Админу{first ? ` (${first.name})` : ""}</option>
            {admins.map((a) => <option key={a.id} value={a.id}>{a.name}{a.telegramLinked ? "" : " — Telegram не привязан"}</option>)}
          </select>
        </Row>
      </div>
      <ErrorMsg error={err} />
      {toast}
    </section>
  );
}

// ---------- Мои уведомления (у каждого свои; Оператор видит этот блок на экране «Уведомления»)

type NotifyView = { telegramLinked: boolean; events: { id: string; label: string; hint: string; telegram: boolean }[] };

export function MyNotify() {
  const { data, error, reload } = useApi<NotifyView>("/me/notify");
  const [toast, show] = useToast();
  const [err, setErr] = useState<string | null>(null);
  const toggle = async (id: string, on: boolean, label: string) => {
    setErr(null);
    try {
      await api("/me/notify", { prefs: { [id]: on } });
      show(`${label}: Telegram ${on ? "включён" : "выключен"}`);
      reload();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Сервер не отвечает");
    }
  };
  return (
    <section className="card">
      <h2>Мои уведомления</h2>
      <div className="desc">В панели приходят все. Отметьте, что дублировать в Telegram. Сохраняется сразу.</div>
      {data && !data.telegramLinked && <div className="msg warn" style={{ marginTop: 12 }}>Telegram не привязан — сообщения бота приходить не будут.</div>}
      <ErrorMsg error={err ?? error} />
      <div style={{ marginTop: 12 }}>
        {data?.events.map((e) => (
          <Row key={e.id} title={e.label} hint={e.hint || undefined}>
            <span className="dim" style={{ fontSize: 12 }}>Telegram</span>
            <Toggle label={`${e.label}: Telegram`} on={e.telegram} onChange={(on) => toggle(e.id, on, e.label)} />
          </Row>
        ))}
      </div>
      {toast}
    </section>
  );
}
