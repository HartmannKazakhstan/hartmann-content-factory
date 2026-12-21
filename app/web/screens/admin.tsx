// Только Админ: Настройки → Операторы (люди и Приглашения) и экран «Ключи».
import { useState } from "react";
import { icons } from "../icons.tsx";
import { ApiError, ErrorMsg, Seg, api, fmtTime, initials, useApi, useToast } from "../lib.tsx";
import { Header } from "./shell.tsx";

// ---------- Настройки (пока готов раздел «Операторы»; остальные — Часть 2)

const SECTIONS: [string, string, boolean][] = [
  ["platforms", "Площадки", false],
  ["ops", "Операторы", true],
  ["report", "Отчёт аналитики", false],
  ["ideas", "Подборка идей", false],
  ["models", "Модели ИИ", false],
  ["notify", "Мои уведомления", false],
  ["storage", "Хранение и копии", false],
];

export function Settings() {
  return (
    <main>
      <Header title="Настройки" sub="Все изменения записываются в Журнал действий" />
      <div className="layout">
        <div className="card menu">
          {SECTIONS.map(([id, title, ready]) => (
            <button key={id} className={id === "ops" ? "on" : ""} disabled={!ready} title={ready ? "" : "Часть 2 «Настройки»"}>
              {id === "ops" ? icons.people : icons.settings}
              {title}
            </button>
          ))}
        </div>
        <People />
      </div>
    </main>
  );
}

type P = {
  id: number; name: string; role: "admin" | "operator"; login: string | null; hasPassword: boolean;
  telegramLinked: boolean; publishMode: "immediate" | "after_approval"; lastLoginAt: string | null;
  activeSessions: number; isMe: boolean;
};
type Inv = { id: number; role: string; createdAt: string; expiresAt: string; createdBy: string | null };

function People() {
  const { data, error, reload } = useApi<{ people: P[]; invitations: Inv[] }>("/people");
  const [toast, show] = useToast();
  const [ask, setAsk] = useState<{ id: number; what: "delete" | "reset" } | null>(null);
  const [invRole, setInvRole] = useState<"operator" | "admin">("operator");
  const [newInv, setNewInv] = useState<{ link: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const act = async (fn: () => Promise<string | void>) => {
    setErr(null);
    try {
      const m = await fn();
      if (m) show(m);
      setAsk(null);
      reload();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Сервер не отвечает");
    }
  };

  const state = (p: P) =>
    !p.login ? <span className="st wt">ещё не создал вход</span>
    : !p.hasPassword ? <span className="st wt">пароль сброшен</span>
    : <span className="st ok">вход есть</span>;

  return (
    <div className="stack" style={{ gap: 24 }}>
      <section className="card">
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2>Люди</h2>
            <div className="desc">Режим публикации задаётся каждому Оператору отдельно</div>
          </div>
          <span className="sp" />
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span className="dim">Пригласить как</span>
            <Seg value={invRole} onChange={setInvRole} options={[["operator", "Оператор"], ["admin", "Админ"]]} />
            <button className="btn p" onClick={() => act(async () => {
              const r = await api("/invitations", { role: invRole });
              setNewInv(r);
            })}>{icons.plus}Пригласить</button>
          </div>
        </div>
        {newInv && (
          <div className="msg ok" style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 10 }}>
            <div>Приглашение создано. Отправьте ссылку человеку — он откроет её в Telegram. Срабатывает один раз, действует 7 дней.</div>
            <div className="linkbox">{newInv.link}</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="btn sm" onClick={() => navigator.clipboard?.writeText(newInv.link).then(() => show("Ссылка скопирована"))}>Скопировать</button>
              <button className="btn sm" onClick={() => setNewInv(null)}>Готово</button>
            </div>
          </div>
        )}
        <ErrorMsg error={err ?? error} />
        <div style={{ marginTop: 12 }}>
          {data?.people.map((p) => (
            <div className="person" key={p.id}>
              <div className="who">
                <span className="av">{initials(p.name)}</span>
                <div>
                  <b>{p.name}</b> {p.isMe && <span className="tag lime">вы</span>}
                  <div className="sub" style={{ marginTop: 0 }}>
                    {p.role === "admin" ? "Админ" : "Оператор"}{p.login ? ` · ${p.login}` : ""} · вход {fmtTime(p.lastLoginAt)}
                  </div>
                </div>
              </div>
              <div className="mode">
                {p.role === "operator" ? (
                  <Seg
                    value={p.publishMode}
                    options={[["immediate", "Сразу"], ["after_approval", "После Одобрения"]]}
                    onChange={(mode) => act(async () => {
                      await api(`/people/${p.id}/publish-mode`, { mode });
                      return `Режим ${p.name}: ${mode === "immediate" ? "«сразу»" : "«после Одобрения»"}`;
                    })}
                  />
                ) : <span className="dim">без Одобрения</span>}
              </div>
              <div className="state">
                {state(p)}
                {p.activeSessions > 0 && <div className="sub" style={{ marginTop: 2 }}>открытых входов: {p.activeSessions}</div>}
              </div>
              <div className="acts">
                {ask?.id === p.id ? (
                  <>
                    <span className="dim">{ask.what === "delete" ? `Удалить ${p.name}?` : `Сбросить пароль ${p.name}?`}</span>
                    <button className="btn sm" onClick={() => setAsk(null)}>Нет</button>
                    <button className="btn sm r" onClick={() => act(async () => {
                      if (ask.what === "delete") {
                        await api(`/people/${p.id}/delete`, {});
                        return `${p.name} удалён, входы завершены`;
                      }
                      const r = await api(`/people/${p.id}/reset-password`, {});
                      return r.sent ? `Пароль сброшен, бот прислал ${p.name} ссылку` : "Пароль сброшен; Telegram не привязан — ссылку не отправить";
                    })}>Да</button>
                  </>
                ) : (
                  <>
                    {p.activeSessions > 0 && !p.isMe && (
                      <button className="btn sm" onClick={() => act(async () => {
                        const r = await api(`/people/${p.id}/end-sessions`, {});
                        return `Завершено входов: ${r.ended}`;
                      })}>Завершить входы</button>
                    )}
                    {p.login && <button className="btn sm" onClick={() => setAsk({ id: p.id, what: "reset" })}>Сбросить пароль</button>}
                    {!p.isMe && <button className="btn sm r" onClick={() => setAsk({ id: p.id, what: "delete" })}>Удалить</button>}
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {data && data.invitations.length > 0 && (
        <section className="card">
          <div className="lbl"><i className="o" />Приглашения ждут ответа · {data.invitations.length}</div>
          <div className="tbl-wrap" style={{ marginTop: 12 }}>
            <table>
              <tbody>
                {data.invitations.map((i) => (
                  <tr key={i.id}>
                    <td>{i.role === "admin" ? "Админ" : "Оператор"}</td>
                    <td className="dim">создал {i.createdBy ?? "—"} · {fmtTime(i.createdAt)}</td>
                    <td className="dim">до {fmtTime(i.expiresAt)}</td>
                    <td className="acts"><button className="btn sm r" onClick={() => act(async () => {
                      await api(`/invitations/${i.id}/cancel`, {});
                      return "Приглашение отменено";
                    })}>Отменить</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {toast}
    </div>
  );
}

// ---------- Ключи

type KeyV = { name: string; label: string; hint?: string; isSet: boolean; setAt: string | null; setBy: string | null };
type Group = { id: string; title: string; note?: string; keys: KeyV[]; check: { at: string; ok: boolean; message: string } | null };

export function Keys() {
  const { data, error, reload } = useApi<Group[]>("/keys");
  const total = data?.flatMap((g) => g.keys) ?? [];
  return (
    <main>
      <Header
        title="Ключи"
        sub={data ? `Задано ${total.filter((k) => k.isSet).length} из ${total.length}. Значения хранятся только в .env на сервере и здесь не показываются.` : "…"}
      />
      <ErrorMsg error={error} />
      <div className="keys">
        {data?.map((g) => <GroupCard key={g.id} g={g} onChange={reload} />)}
      </div>
      <div className="sub">Токены доступа к Площадкам здесь не вводятся: их выдаёт кнопка «Подключить» в Настройках → Площадки (Часть 2).</div>
    </main>
  );
}

function GroupCard({ g, onChange }: { g: Group; onChange: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [check, setCheck] = useState(g.check);
  const allSet = g.keys.every((k) => k.isSet);

  const save = async (k: KeyV) => {
    setBusy(k.name);
    setErr(null);
    try {
      const r = await api(`/keys/${k.name}`, { value: values[k.name] ?? "" });
      setValues((v) => ({ ...v, [k.name]: "" }));
      setCheck(r.check);
      onChange();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Сервер не отвечает");
    } finally {
      setBusy(null);
    }
  };
  const runCheck = async () => {
    setBusy("check");
    try {
      setCheck(await api(`/keys/check/${g.id}`, {}));
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Сервер не отвечает");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card">
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div className="lbl"><i className={allSet ? "" : "o"} />{g.title}</div>
        <span className="sp" />
        <span className={`st ${allSet ? "ok" : "off"}`}>{allSet ? "задан" : "не задан"}</span>
      </div>
      {g.note && <div className="sub" style={{ marginTop: 8 }}>{g.note}</div>}
      <div style={{ marginTop: 8 }}>
        {g.keys.map((k) => (
          <div className="key" key={k.name}>
            <div className="field">
              <label>{k.label}<em>{k.name}</em></label>
              <input
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                placeholder={k.isSet ? "•••••••• (задан — введите новый, чтобы заменить)" : k.hint ?? ""}
                value={values[k.name] ?? ""}
                onChange={(e) => setValues((v) => ({ ...v, [k.name]: e.target.value }))}
              />
            </div>
            <button className={`btn ${values[k.name] ? "p" : ""}`} disabled={!values[k.name] || busy !== null} onClick={() => save(k)}>
              {busy === k.name ? "Сохраняю…" : k.isSet ? "Заменить" : "Сохранить"}
            </button>
            {k.isSet && (
              <div className="meta">
                <span className="st ok">задан{k.setAt ? ` · ${fmtTime(k.setAt)}` : ""}{k.setBy ? ` · ${k.setBy}` : ""}</span>
              </div>
            )}
          </div>
        ))}
      </div>
      <ErrorMsg error={err} />
      <div className="check">
        <div className="res">
          {check
            ? <span className={`st ${check.ok ? "ok" : "er"}`}>{check.message} · {fmtTime(check.at)}</span>
            : <span className="dim">ещё не проверялся</span>}
        </div>
        <button className="btn sm" disabled={busy !== null} onClick={runCheck}>{busy === "check" ? "Проверяю…" : "Проверить"}</button>
      </div>
    </section>
  );
}
