// Панель Контент-завода: тёмный дизайн по образцам prototypes/design/ (тикет 11), экраны Части 1 (тикет 23).
import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { api, usePath, type Person } from "./lib.tsx";
import { Keys } from "./screens/admin.tsx";
import { Login, Reset, Setup, Welcome } from "./screens/auth.tsx";
import { DevTelegram } from "./screens/devtelegram.tsx";
import { Home, Journal, Notifications, Sessions, Soon } from "./screens/pages.tsx";
import { Settings } from "./screens/settings.tsx";
import { Shell } from "./screens/shell.tsx";

const PUBLIC = ["/login", "/reset", "/welcome", "/setup", "/dev/telegram"];

function App() {
  const [path, go] = usePath();
  const [me, setMe] = useState<{ person: Person; unreadNotifications: number } | null | "anon">(null);

  const loadMe = useCallback(() => {
    api("/me").then(setMe).catch(() => setMe("anon"));
  }, []);
  useEffect(loadMe, [loadMe]);

  // Пока нет первого Админа — ведём на установку.
  useEffect(() => {
    if (me !== "anon" || PUBLIC.some((p) => path.startsWith(p))) return;
    api("/setup/state")
      .then((s) => go(s.needed ? "/setup" : "/login"))
      .catch(() => go("/login"));
  }, [me, path, go]);

  const entered = () => {
    history.replaceState(null, "", "/");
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
  if (path === "/") screen = <Home me={me.person} />;
  else if (path.startsWith("/sessions")) screen = <Sessions />;
  else if (admin && path.startsWith("/keys")) screen = <Keys />;
  else if (admin && path.startsWith("/journal")) screen = <Journal />;
  else if (admin && path.startsWith("/settings")) screen = <Settings path={path} go={go} />;
  else if (path.startsWith("/notifications")) screen = <Notifications />;
  else screen = <Soon path={path} />;

  return (
    <Shell me={me.person} unread={me.unreadNotifications} path={path} go={go}>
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
