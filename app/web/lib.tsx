// Запросы к API, маленький роутер, общие кусочки интерфейса.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

export type Person = { id: number; name: string; role: "admin" | "operator"; login: string | null; publishMode: string };

export class ApiError extends Error {
  status: number;
  body: any;
  constructor(status: number, body: any) {
    super(body?.message ?? body?.error ?? `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json);
  return json as T;
}

/** Загрузить данные экрана; reload() — обновить. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    if (!path) return;
    api<T>(path)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: ApiError) => {
        if (e.status === 401) location.assign("/login");
        setError(e.message);
      });
  }, [path]);
  useEffect(reload, [reload]);
  return { data, error, reload };
}

// ---- роутер: путь в адресной строке

export function usePath(): [string, (to: string) => void] {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  const go = useCallback((to: string) => {
    history.pushState(null, "", to);
    setPath(new URL(to, location.href).pathname);
    scrollTo(0, 0);
  }, []);
  return [path, go];
}

export function Link({ to, go, className, children, title, label, current }: { to: string; go: (to: string) => void; className?: string; children: ReactNode; title?: string; label?: string; current?: boolean }) {
  return (
    <a
      href={to}
      className={className}
      title={title}
      aria-label={label}
      aria-current={current ? "page" : undefined}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        go(to);
      }}
    >
      {children}
    </a>
  );
}

// ---- форматирование

const tz = "Asia/Almaty";
export function fmtTime(isoStr: string | null): string {
  if (!isoStr) return "—";
  const d = new Date(isoStr);
  const now = new Date();
  const day = (x: Date) => x.toLocaleDateString("ru-RU", { timeZone: tz });
  const time = d.toLocaleTimeString("ru-RU", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
  if (day(d) === day(now)) return `сегодня ${time}`;
  if (day(d) === day(new Date(now.getTime() - 86400_000))) return `вчера ${time}`;
  return `${d.toLocaleDateString("ru-RU", { timeZone: tz, day: "2-digit", month: "2-digit", year: d.getFullYear() === now.getFullYear() ? undefined : "2-digit" })} ${time}`;
}

export function todayLine(): string {
  return new Date().toLocaleDateString("ru-RU", { timeZone: tz, weekday: "long", day: "numeric", month: "long" });
}

// ---- мелочи интерфейса

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="seg">
      {options.map(([v, label]) => (
        <button key={v} type="button" aria-pressed={v === value} className={v === value ? "on" : ""} onClick={() => v !== value && onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function useToast(): [ReactNode, (msg: string) => void] {
  const [msg, setMsg] = useState<string | null>(null);
  const show = useCallback((m: string) => {
    setMsg(m);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => setMsg(null), 3500);
  }, []);
  // Обёртка живёт на экране всегда: иначе программа чтения экрана не заметит появившийся текст.
  return [<div role="status">{msg && <div className="toast">{msg}</div>}</div>, show];
}

export function ErrorMsg({ error }: { error: string | null }) {
  return error ? <div className="msg err" role="alert">{error}</div> : null;
}

/** Пока данные едут: серые полосы вместо пустого места. */
export function Loading({ lines = 4, card = false }: { lines?: number; card?: boolean }) {
  return (
    <div className={card ? "card skel" : "skel"} role="status">
      <span className="vh">Загрузка…</span>
      {Array.from({ length: lines }, (_, i) => <span key={i} aria-hidden="true" />)}
    </div>
  );
}

/** Шторка снизу: Tab не уходит под неё, Escape и клик мимо закрывают, фокус возвращается на кнопку, которая её открыла. */
export function Sheet({ label, className = "", onClose, children }: { label: string; className?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    el.showModal();
    return () => {
      el.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`sheet ${className}`}
      aria-label={label}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        if (e.target === e.currentTarget && (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right)) onClose();
      }}
    >
      <div className="grip" />
      {children}
    </dialog>
  );
}

export function initials(name: string): string {
  return name.trim().slice(0, 1).toUpperCase() || "?";
}

/** Кадр текущей версии файла Видео (тикет 44): номер версии — для адреса, размеры — для формы. */
export type ThumbInfo = { v: number; w: number | null; h: number | null };

/**
 * Превью Видео: кадр целиком (contain), по бокам — тот же кадр размыто, чтобы 9:16 и 16:9 не обрезались
 * и не оставляли пустых полос. Нет кадра или не загрузился — прежняя серая заглушка.
 */
export function Thumb({ id, thumb, className = "th" }: { id: number; thumb: ThumbInfo | null | undefined; className?: string }) {
  const [bad, setBad] = useState<string | null>(null);
  const src = thumb ? `/api/videos/${id}/thumb?v=${thumb.v}` : null;
  const ok = src !== null && bad !== src;
  const ar = thumb?.w && thumb?.h ? `${thumb.w} / ${thumb.h}` : undefined;
  return (
    <span className={`${className}${ok ? " has" : ""}${thumb?.w && thumb?.h && thumb.h > thumb.w ? " tall" : ""}`}
      style={ar ? ({ "--ar": ar } as CSSProperties) : undefined}>
      {ok && (
        <>
          <img className="thb" src={src} alt="" aria-hidden="true" loading="lazy" decoding="async" />
          <img className="thf" src={src} alt="" loading="lazy" decoding="async" onError={() => setBad(src)} />
        </>
      )}
    </span>
  );
}
