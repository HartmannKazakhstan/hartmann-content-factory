// Каркас панели: меню слева на компьютере, вкладки внизу на телефоне (тикет 11).
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { icons } from "../icons.tsx";
import { Link, Sheet, api, type Person } from "../lib.tsx";

export type Item = { to: string; title: string; icon: ReactNode; badge?: number; badgeWord?: string; short?: string; line?: boolean };

/** Меню по роли (тикет 11): Админ видит всё, Оператор — свои Видео, Календарь, Уведомления, Мои входы. */
export function menuFor(p: Person, unread: number, queue = 0): { side: Item[]; tabs: Item[]; more: Item[] } {
  const bell: Item = { to: "/notifications", title: "Уведомления", icon: icons.bell, badge: unread || undefined, badgeWord: "непрочитанных" };
  const sessions: Item = { to: "/sessions", title: "Мои входы", icon: icons.devices };
  if (p.role === "operator") {
    const side: Item[] = [
      { to: "/", title: "Мои Видео", icon: icons.videos },
      { to: "/calendar", title: "Календарь", icon: icons.calendar },
      { to: "/ideas", title: "Идеи", icon: icons.ideas },
      bell,
      sessions,
    ];
    return { side, tabs: side, more: [] };
  }
  const videos: Item = { to: "/", title: "Видео", icon: icons.videos };
  const approval: Item = { to: "/approval", title: "Одобрение", icon: icons.approval, badge: queue || undefined, badgeWord: "ждут решения" };
  const calendar: Item = { to: "/calendar", title: "Календарь", icon: icons.calendar };
  const reports: Item = { to: "/reports", title: "Отчёты", icon: icons.reports };
  const rest: Item[] = [
    { to: "/ideas", title: "Идеи", icon: icons.ideas },
    bell,
    { to: "/settings", title: "Настройки", icon: icons.settings, line: true },
    { to: "/keys", title: "Ключи", icon: icons.keys },
    { to: "/journal", title: "Журнал действий", short: "Журнал", icon: icons.journal },
    sessions,
  ];
  return { side: [videos, approval, calendar, reports, ...rest], tabs: [videos, approval, calendar, reports], more: rest };
}

/** Название пункта для программы чтения экрана: со счётчиком словами. */
const say = (m: Item) => (m.badge ? `${m.title}, ${m.badge} ${m.badgeWord ?? ""}`.trim() : m.title);

/** Короткие подписи вкладок на телефоне: у Оператора их шесть в ряд. */
const TAB_NAME: Record<string, string> = { "/": "Видео", "/notifications": "События", "/sessions": "Входы" };

const isOn = (path: string, to: string) => (to === "/" ? path === "/" : path.startsWith(to));

export function Shell({ me, unread, queue = 0, path, go, children }: { me: Person; unread: number; queue?: number; path: string; go: (to: string) => void; children: ReactNode }) {
  const { side, tabs, more } = menuFor(me, unread, queue);
  const [sheet, setSheet] = useState(false);
  const logout = async () => {
    await api("/auth/logout", {}).catch(() => {});
    location.assign("/login");
  };
  useEffect(() => {
    const now = side.find((m) => isOn(path, m.to));
    document.title = now ? `${now.title} · Контент-завод` : "Контент-завод";
  });
  const moreOn = more.some((m) => isOn(path, m.to));
  return (
    <div className="app">
      <a className="skip" href="#main" onClick={(e) => {
        e.preventDefault();
        const el = document.querySelector("main");
        el?.setAttribute("tabindex", "-1");
        el?.focus();
      }}>К содержимому</a>
      <nav className="side" aria-label="Разделы">
        <div className="logo" title="Hartmann Kazakhstan">HK</div>
        {side.map((m) => (
          <Fragment key={m.to}>
            {m.line && <hr />}
            <Link to={m.to} go={go} title={m.title} label={say(m)} current={isOn(path, m.to)} className={isOn(path, m.to) ? "on" : ""}>
              {m.icon}
              <span className="t">{m.short ?? m.title}</span>
              {m.badge ? <span className="b">{m.badge > 99 ? "99+" : m.badge}</span> : null}
            </Link>
          </Fragment>
        ))}
        <span className="grow" />
        <a href="/logout" title={`Выйти · ${me.name}`} onClick={(e) => { e.preventDefault(); void logout(); }}>
          {icons.logout}
          <span className="t">Выйти</span>
        </a>
      </nav>

      {children}

      <nav className="tabbar" aria-label="Разделы">
        {tabs.map((m) => (
          <Link key={m.to} to={m.to} go={go} label={say(m)} current={isOn(path, m.to)} className={isOn(path, m.to) ? "on" : ""}>
            {m.icon}
            {TAB_NAME[m.to] ?? m.title}
            {m.badge ? <span className="b">{m.badge > 99 ? "99+" : m.badge}</span> : null}
          </Link>
        ))}
        {more.length > 0 && (
          <a href="#more" role="button" aria-haspopup="dialog" className={moreOn ? "on" : ""} onClick={(e) => { e.preventDefault(); setSheet(true); }}>
            {icons.more}Ещё
          </a>
        )}
        {more.length === 0 && (
          <a href="/logout" onClick={(e) => { e.preventDefault(); void logout(); }}>{icons.logout}Выйти</a>
        )}
      </nav>
      {sheet && (
        <Sheet label="Остальные разделы" onClose={() => setSheet(false)}>
            {more.map((m) => (
              <a key={m.to} href={m.to} aria-label={say(m)} aria-current={isOn(path, m.to) ? "page" : undefined} className={isOn(path, m.to) ? "on" : ""} onClick={(e) => { e.preventDefault(); setSheet(false); go(m.to); }}>
                {m.icon}
                {m.title}
                {m.badge ? <span className="tag" style={{ marginLeft: "auto" }}>{m.badge}</span> : null}
              </a>
            ))}
            <a href="/logout" onClick={(e) => { e.preventDefault(); void logout(); }}>{icons.logout}Выйти · {me.name}</a>
        </Sheet>
      )}
    </div>
  );
}

export function Header({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return (
    <header className="top">
      <div>
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      <div className="sp" />
      {children}
    </header>
  );
}
