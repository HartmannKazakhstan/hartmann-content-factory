// Экраны без входа: установка, вход (пароль → код), «Забыли пароль?», сброс, «Создать вход в панель».
import { useEffect, useId, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";
import { ApiError, ErrorMsg, api } from "../lib.tsx";

function AuthCard({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <div className="auth">
      <form className="card" onSubmit={(e) => e.preventDefault()}>
        <div className="head">
          <div className="logo" style={{ margin: 0 }}>HK</div>
          <div>
            <h1 style={{ fontSize: "var(--fs-xl)" }}>{title}</h1>
            {sub && <div className="sub">{sub}</div>}
          </div>
        </div>
        {children}
      </form>
    </div>
  );
}

function Field({ label, hint, ...p }: { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {hint && <em>{hint}</em>}
      </label>
      <input id={id} {...p} />
    </div>
  );
}

const errText = (e: unknown) => (e instanceof ApiError ? e.message : "Сервер не отвечает");
const untilText = (iso: string) =>
  new Date(iso).toLocaleTimeString("ru-RU", { timeZone: "Asia/Almaty", hour: "2-digit", minute: "2-digit" });

// ---------- вход

export function Login({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<"password" | "code" | "forgot" | "forgot-sent">("password");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = (fn: () => Promise<void>) => async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const submitPassword = run(async () => {
    try {
      const r = await api("/auth/login", { login, password });
      if (r.needCode) {
        setStep("code");
        setCode("");
      } else onDone();
    } catch (e) {
      if (e instanceof ApiError && e.body?.error === "locked") {
        throw new ApiError(429, { message: `Вход закрыт до ${untilText(e.body.until)} после 5 неверных паролей. Админам отправлено Уведомление.` });
      }
      if (e instanceof ApiError && e.body?.error === "bad_credentials") {
        const left = e.body.attemptsLeft as number;
        throw new ApiError(401, { message: `Неверный логин или пароль. Осталось попыток: ${left}` });
      }
      throw e;
    }
  });

  const submitCode = run(async () => {
    try {
      await api("/auth/code", { code });
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.body?.error === "bad_code") {
        throw new ApiError(401, { message: `Неверный код. Осталось попыток: ${e.body.attemptsLeft}` });
      }
      if (e instanceof ApiError && e.body?.error === "expired") {
        setStep("password");
        setPassword("");
        throw new ApiError(410, { message: "Код устарел — войдите ещё раз, бот пришлёт новый." });
      }
      throw e;
    }
  });

  const submitForgot = run(async () => {
    await api("/auth/forgot", { login });
    setStep("forgot-sent");
  });

  if (step === "code") {
    return (
      <AuthCard title="Код из Telegram" sub="Бот прислал 6 цифр. Код действует 5 минут.">
        <ErrorMsg error={error} />
        <input
          className="code-input num"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
        />
        <button className="btn p wide" disabled={busy || code.length !== 6} onClick={submitCode}>Войти</button>
        <button className="btn wide" type="button" onClick={() => { setStep("password"); setError(null); }}>← Назад</button>
      </AuthCard>
    );
  }

  if (step === "forgot" || step === "forgot-sent") {
    return (
      <AuthCard title="Сброс пароля" sub="Ссылку на новый пароль пришлёт бот в Telegram">
        {step === "forgot-sent" ? (
          <div className="msg ok">Если такой логин есть, бот уже прислал ссылку. Она действует 15 минут.</div>
        ) : (
          <>
            <ErrorMsg error={error} />
            <Field label="Логин" value={login} onChange={(e) => setLogin(e.target.value)} autoFocus autoComplete="username" />
            <button className="btn p wide" disabled={busy || !login} onClick={submitForgot}>Прислать ссылку</button>
          </>
        )}
        <button className="btn wide" type="button" onClick={() => { setStep("password"); setError(null); }}>← Ко входу</button>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Контент-завод" sub="Hartmann Kazakhstan · вход в панель">
      <ErrorMsg error={error} />
      <Field label="Логин" value={login} onChange={(e) => setLogin(e.target.value)} autoFocus autoComplete="username" />
      <Field label="Пароль" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
      <button className="btn p wide" disabled={busy || !login || !password} onClick={submitPassword}>Войти</button>
      <button className="btn wide" type="button" onClick={() => { setStep("forgot"); setError(null); }}>Забыли пароль?</button>
    </AuthCard>
  );
}

// ---------- новый пароль по ссылке и «Создать вход в панель»

function useLinkInfo() {
  const token = new URLSearchParams(location.search).get("t") ?? "";
  const [info, setInfo] = useState<{ kind: string; name: string; login: string | null } | null | "bad">(null);
  useEffect(() => {
    api(`/auth/link?t=${encodeURIComponent(token)}`).then(setInfo).catch(() => setInfo("bad"));
  }, [token]);
  return { token, info };
}

function PasswordPair({ p1, p2, set1, set2 }: { p1: string; p2: string; set1: (v: string) => void; set2: (v: string) => void }) {
  return (
    <>
      <Field label="Новый пароль" hint="не короче 10 символов" type="password" value={p1} onChange={(e) => set1(e.target.value)} autoComplete="new-password" />
      <Field label="Ещё раз" type="password" value={p2} onChange={(e) => set2(e.target.value)} autoComplete="new-password" />
    </>
  );
}

const pairError = (p1: string, p2: string) =>
  p1.length < 10 ? "Пароль — не короче 10 символов" : p1 !== p2 ? "Пароли не совпадают" : null;

export function Reset({ go }: { go: (to: string) => void }) {
  const { token, info } = useLinkInfo();
  const [p1, setP1] = useState("");
  const [p2, setP2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  if (info === null) return <AuthCard title="Сброс пароля"><div className="sub">Проверяю ссылку…</div></AuthCard>;
  if (info === "bad" || info.kind !== "reset") {
    return (
      <AuthCard title="Ссылка не действует" sub="Она живёт 15 минут и срабатывает один раз">
        <button className="btn p wide" onClick={() => go("/login")}>Запросить новую</button>
      </AuthCard>
    );
  }
  if (done) {
    return (
      <AuthCard title="Пароль изменён" sub="Все прежние входы завершены — войдите заново">
        <button className="btn p wide" onClick={() => go("/login")}>Ко входу</button>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Новый пароль" sub={`${info.name} · логин ${info.login}`}>
      <ErrorMsg error={error} />
      <PasswordPair p1={p1} p2={p2} set1={setP1} set2={setP2} />
      <button
        className="btn p wide"
        onClick={async () => {
          const pe = pairError(p1, p2);
          if (pe) return setError(pe);
          try {
            await api("/auth/reset", { token, password: p1 });
            setDone(true);
          } catch (e) {
            setError(errText(e));
          }
        }}
      >
        Сохранить пароль
      </button>
    </AuthCard>
  );
}

export function Welcome({ onDone, go }: { onDone: () => void; go: (to: string) => void }) {
  const { token, info } = useLinkInfo();
  const [login, setLogin] = useState("");
  const [p1, setP1] = useState("");
  const [p2, setP2] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (info === null) return <AuthCard title="Вход в панель"><div className="sub">Проверяю ссылку…</div></AuthCard>;
  if (info === "bad" || info.kind !== "create_login") {
    return (
      <AuthCard title="Ссылка не действует" sub="Она живёт 24 часа и срабатывает один раз. Напишите боту /reset — он пришлёт новую.">
        <button className="btn wide" onClick={() => go("/login")}>Ко входу</button>
      </AuthCard>
    );
  }
  return (
    <AuthCard title={`Здравствуйте, ${info.name}!`} sub="Придумайте логин и пароль для входа в панель">
      <ErrorMsg error={error} />
      <Field label="Логин" hint="латиница и цифры" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoFocus />
      <PasswordPair p1={p1} p2={p2} set1={setP1} set2={setP2} />
      <button
        className="btn p wide"
        onClick={async () => {
          const pe = pairError(p1, p2);
          if (pe) return setError(pe);
          try {
            await api("/auth/create-login", { token, login, password: p1 });
            onDone();
          } catch (e) {
            setError(errText(e));
          }
        }}
      >
        Создать вход
      </button>
    </AuthCard>
  );
}

// ---------- установка: первый Админ

export function Setup({ go }: { go: (to: string) => void }) {
  const [step, setStep] = useState<"code" | "bot" | "admin" | "bind" | "done">("code");
  const [setupCode, setSetupCode] = useState("");
  const [botToken, setBotToken] = useState("");
  const [name, setName] = useState("");
  const [login, setLogin] = useState("");
  const [p1, setP1] = useState("");
  const [p2, setP2] = useState("");
  const [bindLink, setBindLink] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Ждём, пока Админ откроет бота по ссылке привязки.
  useEffect(() => {
    if (step !== "bind") return;
    const t = setInterval(async () => {
      const s = await api("/setup/state").catch(() => null);
      if (s && !s.needed) setStep("done");
    }, 2000);
    return () => clearInterval(t);
  }, [step]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const order = ["code", "bot", "admin", "bind", "done"];
  const bar = (
    <div className="steps">{order.slice(0, 4).map((s, i) => <span key={s} className={order.indexOf(step) >= i ? "on" : ""} />)}</div>
  );

  if (step === "code") {
    return (
      <AuthCard title="Установка" sub="Первый Админ. Код установки лежит на сервере в файле data/setup-code.txt">
        {bar}
        <ErrorMsg error={error} />
        <Field label="Код установки" value={setupCode} onChange={(e) => setSetupCode(e.target.value)} autoFocus />
        <button
          className="btn p wide"
          disabled={busy || !setupCode}
          onClick={() =>
            run(async () => {
              await api("/setup/check-code", { setupCode });
              const s = await api("/setup/state");
              setStep(s.botReady ? "admin" : "bot");
            })
          }
        >
          Дальше
        </button>
      </AuthCard>
    );
  }
  if (step === "bot") {
    return (
      <AuthCard title="Бот в Telegram" sub="Через бота приходят коды входа, Приглашения и сброс пароля">
        {bar}
        <ErrorMsg error={error} />
        <Field label="Токен бота" hint="от @BotFather" type="password" autoComplete="off" value={botToken} onChange={(e) => setBotToken(e.target.value)} />
        <div className="sub">Токен сохраняется только в файле .env на сервере и больше нигде не показывается.</div>
        <button className="btn p wide" disabled={busy || !botToken} onClick={() => run(async () => {
          await api("/setup/bot-token", { setupCode, token: botToken });
          setBotToken("");
          setStep("admin");
        })}>Сохранить и проверить</button>
      </AuthCard>
    );
  }
  if (step === "admin") {
    return (
      <AuthCard title="Первый Админ" sub="Логин и пароль для входа в панель">
        {bar}
        <ErrorMsg error={error} />
        <Field label="Имя" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <Field label="Логин" hint="латиница и цифры" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" />
        <PasswordPair p1={p1} p2={p2} set1={setP1} set2={setP2} />
        <button className="btn p wide" disabled={busy || !login} onClick={() => run(async () => {
          const pe = pairError(p1, p2);
          if (pe) throw new ApiError(400, { message: pe });
          const r = await api("/setup/admin", { setupCode, displayName: name, login, password: p1 });
          setBindLink(r.bindLink);
          setStep("bind");
        })}>Создать</button>
      </AuthCard>
    );
  }
  if (step === "bind") {
    return (
      <AuthCard title="Привяжите Telegram" sub="Откройте ссылку и нажмите «Старт» — сюда бот будет присылать коды входа">
        {bar}
        <a className="btn p wide" href={bindLink} target="_blank" rel="noreferrer">Открыть бота в Telegram</a>
        <div className="linkbox">{bindLink}</div>
        <div className="sub">Ссылка действует 30 минут. Жду ответа от бота…</div>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Установка завершена" sub="Теперь войдите: логин, пароль и код из Telegram">
      <button className="btn p wide" onClick={() => go("/login")}>Войти</button>
    </AuthCard>
  );
}
