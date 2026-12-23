// Каркас панели: меню слева на компьютере, вкладки внизу на телефоне (тикет 11).
import { useState, type ReactNode } from "react";
import { icons } from "../icons.tsx";
import { Link, api, type Person } from "../lib.tsx";

export type Item = { to: string; title: string; icon: ReactNode; badge?: number };

/** Меню по роли (тикет 11): Админ видит всё, Оператор — свои Видео, Календарь, Уведомления, Мои входы. */
export function menuFor(p: Person, unread: number, queue = 0): { side: Item[]; tabs: Item[]; more: Item[] } {
  const bell: Item = { to: "/notifications", title: "Уведомления", icon: icons.bell, badge: unread || undefined };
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
  const approval: Item = { to: "/approval", title: "Одобрение", icon: icons.approval, badge: queue || undefined };
  const calendar: Item = { to: "/calendar", title: "Календарь", icon: icons.calendar };
  const reports: Item = { to: "/reports", title: "Отчёты", icon: icons.reports };
  const rest: Item[] = [
    { to: "/ideas", title: "Идеи", icon: icons.ideas },
    bell,
    { to: "/settings", title: "Настройки", icon: icons.settings },
    { to: "/keys", title: "Ключи", icon: icons.keys },
    { to: "/journal", title: "Журнал действий", icon: icons.journal },
    sessions,
  ];
  return { side: [videos, approval, calendar, reports, ...rest], tabs: [videos, approval, calendar, reports], more: rest };
}

const isOn = (path: string, to: string) => (to === "/" ? path === "/" : path.startsWith(to));

export function Shell({ me, unread, queue = 0, path, go, children }: { me: Person; unread: number; queue?: number; path: string; go: (to: string) => void; children: ReactNode }) {
  const { side, tabs, more } = menuFor(me, unread, queue);
  const [sheet, setSheet] = useState(false);
  const logout = async () => {
    await api("/auth/logout", {}).catch(() => {});
    location.assign("/login");
  };
  const moreOn = more.some((m) => isOn(path, m.to));
  return (
    <div className="app">
      <nav className="side">
        <div className="logo" title="Hartmann Kazakhstan">HK</div>
        {side.map((m) => (
          <Link key={m.to} to={m.to} go={go} title={m.title} className={isOn(path, m.to) ? "on" : ""}>
            {m.icon}
            {m.badge ? <span className="b">{m.badge}</span> : null}
          </Link>
        ))}
        <span className="grow" />
        <a href="/logout" data-tip={`Выйти · ${me.name}`} aria-label="Выйти" onClick={(e) => { e.preventDefault(); void logout(); }}>
          {icons.logout}
        </a>
      </nav>

      {children}

      <div className="tabbar">
        {tabs.map((m) => (
          <Link key={m.to} to={m.to} go={go} className={isOn(path, m.to) ? "on" : ""}>
            {m.icon}
            {m.title.replace("Мои Видео", "Видео")}
            {m.badge ? <span className="b">{m.badge}</span> : null}
          </Link>
        ))}
        {more.length > 0 && (
          <a href="#more" className={moreOn ? "on" : ""} onClick={(e) => { e.preventDefault(); setSheet(true); }}>
            {icons.more}Ещё
          </a>
        )}
        {more.length === 0 && (
          <a href="/logout" onClick={(e) => { e.preventDefault(); void logout(); }}>{icons.logout}Выйти</a>
        )}
      </div>
      {sheet && (
        <>
          <div className="sheet-bg" onClick={() => setSheet(false)} />
          <div className="sheet">
            <div className="grip" />
            {more.map((m) => (
              <a key={m.to} href={m.to} className={isOn(path, m.to) ? "on" : ""} onClick={(e) => { e.preventDefault(); setSheet(false); go(m.to); }}>
                {m.icon}
                {m.title}
                {m.badge ? <span className="tag" style={{ marginLeft: "auto" }}>{m.badge}</span> : null}
              </a>
            ))}
            <a href="/logout" onClick={(e) => { e.preventDefault(); void logout(); }}>{icons.logout}Выйти · {me.name}</a>
          </div>
        </>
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
