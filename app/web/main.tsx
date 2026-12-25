// Панель Контент-завода: тёмный дизайн по образцам prototypes/design/ (тикет 11), экраны Части 1 (тикет 23).
import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { api, usePath, type Person } from "./lib.tsx";
import { Keys } from "./screens/admin.tsx";
import { Login, Reset, Setup, Welcome } from "./screens/auth.tsx";
import { DevTelegram } from "./screens/devtelegram.tsx";
import { Journal, Notifications, ServerStatus, NoPage, Sessions } from "./screens/pages.tsx";
import { ArchiveScreen, Home, VideoScreen } from "./screens/videos.tsx";
import { Upload } from "./screens/upload.tsx";
import { ApprovalScreen } from "./screens/approval.tsx";
import { CalendarScreen } from "./screens/calendar.tsx";
import { Settings } from "./screens/settings.tsx";
import { Shell } from "./screens/shell.tsx";
import { IdeasScreen } from "./screens/ideas.tsx";
import { AllIdeasScreen, DigestsScreen } from "./screens/digests.tsx";
import { HitsScreen } from "./screens/hits.tsx";
import { ReportsScreen } from "./screens/reports.tsx";

const PUBLIC = ["/login", "/reset", "/welcome", "/setup", "/dev/telegram"];
const BACK = "cf_back";

function App() {
  const [path, go] = usePath();
  const [me, setMe] = useState<{ person: Person; unreadNotifications: number; approvalQueue: number } | null | "anon">(null);

  const loadMe = useCallback(() => {
    api("/me").then(setMe).catch(() => setMe("anon"));
  }, []);
  useEffect(loadMe, [loadMe]);
  // Счётчик непрочитанных Уведомлений и очередь Одобрения — свежие раз в минуту.
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) api("/me").then(setMe).catch(() => {}); }, 60_000);
    return () => clearInterval(t);
  }, []);

  // Пока нет первого Админа — ведём на установку.
  useEffect(() => {
    if (me !== "anon" || PUBLIC.some((p) => path.startsWith(p))) return;
    // Пришёл по кнопке из Telegram без входа — после входа вернём на тот же экран.
    if (path !== "/") sessionStorage.setItem(BACK, path);
    api("/setup/state")
      .then((s) => go(s.needed ? "/setup" : "/login"))
      .catch(() => go("/login"));
  }, [me, path, go]);

  const entered = () => {
    const back = sessionStorage.getItem(BACK) ?? "/";
    sessionStorage.removeItem(BACK);
    history.replaceState(null, "", /^\/(?!\/)/.test(back) ? back : "/");
    location.reload();
  };

  if (path.startsWith("/dev/telegram")) return <DevTelegram />;
  if (path.startsWith("/setup")) return <Setup go={go} />;
  if (path.startsWith("/reset")) return <Reset go={go} />;
  if (path.startsWith("/welcome")) return <Welcome onDone={entered} go={go} />;
  if (path.startsWith("/login")) return me && me !== "anon" ? <Redirect go={go} /> : <Login onDone={entered} />;
  if (me === null || me === "anon") return null;

  const admin = me.person.role === "admin";
  let screen;
  const video = /^\/videos\/(\d+)(\/replace)?$/.exec(path);
  if (path === "/") screen = <Home me={me.person} go={go} extra={admin ? <ServerStatus /> : null} />;
  else if (path === "/upload") screen = <Upload go={go} />;
  else if (path === "/videos/archive") screen = <ArchiveScreen me={me.person} go={go} />;
  else if (video?.[2]) screen = <Upload go={go} replaceId={Number(video[1])} />;
  else if (video) screen = <VideoScreen key={video[1]} id={Number(video[1])} go={go} />;
  else if (admin && /^\/approval(\/\d+)?$/.test(path)) {
    const m = /^\/approval\/(\d+)$/.exec(path);
    screen = <ApprovalScreen id={m ? Number(m[1]) : null} go={go} onChanged={loadMe} />;
  }
  else if (path === "/calendar") screen = <CalendarScreen me={me.person} go={go} />;
  else if (path === "/ideas" || /^\/ideas\/notes\/\d+$/.test(path)) screen = <IdeasScreen me={me.person} path={path} go={go} />;
  else if (admin && /^\/ideas\/hits(\/\d+)?$/.test(path)) screen = <HitsScreen path={path} go={go} />;
  else if (admin && /^\/ideas\/digests(\/\d+)?$/.test(path)) screen = <DigestsScreen path={path} go={go} />;
  else if (admin && path === "/ideas/all") screen = <AllIdeasScreen go={go} />;
  else if (admin && /^\/reports(\/|$)/.test(path)) screen = <ReportsScreen path={path} go={go} />;
  else if (path.startsWith("/sessions")) screen = <Sessions />;
  else if (admin && path.startsWith("/keys")) screen = <Keys />;
  else if (admin && path.startsWith("/journal")) screen = <Journal />;
  else if (admin && path.startsWith("/settings")) screen = <Settings path={path} go={go} />;
  else if (path.startsWith("/notifications")) screen = <Notifications me={me.person} go={go} onChanged={loadMe} />;
  else screen = <NoPage />;

  return (
    <Shell me={me.person} unread={me.unreadNotifications} queue={me.approvalQueue} path={path} go={go}>
      {screen}
    </Shell>
  );
}

function Redirect({ go }: { go: (to: string) => void }) {
  useEffect(() => go("/"), [go]);
  return null;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
