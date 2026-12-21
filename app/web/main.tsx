// Панель. Каркас: экраны и тёмный дизайн — тикет 23 (образец prototypes/design/panel-dark.html).
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

function App() {
  const [health, setHealth] = useState<string>("проверяю…");
  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((h) => setHealth(`сборка ${h.build}, база v${h.schema}`))
      .catch(() => setHealth("сервер не отвечает"));
  }, []);
  return (
    <main style={{ fontFamily: "system-ui", padding: 24, background: "#111", color: "#eee", minHeight: "100vh" }}>
      <h1>Контент-завод</h1>
      <p>{health}</p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
