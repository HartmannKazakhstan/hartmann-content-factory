// Только для проверки на ПК (TELEGRAM_FAKE=1): что «прислал» бот и кнопка «открыть ссылку бота».
import { useEffect, useState } from "react";
import { api } from "../lib.tsx";

type Msg = { at: string; chatId: number; text: string; button?: { text: string; url: string } };

export function DevTelegram() {
  const [data, setData] = useState<{ username: string; messages: Msg[] } | null>(null);
  const [link, setLink] = useState("");
  const [fromId, setFromId] = useState("1001");
  const [name, setName] = useState("Ержан");
  const load = () => api("/dev/telegram").then(setData).catch(() => setData(null));
  useEffect(() => {
    load();
    const t = setInterval(load, 1500);
    return () => clearInterval(t);
  }, []);
  const send = async (text: string) => {
    await api("/dev/telegram/send", { fromId: Number(fromId), firstName: name, text });
    setTimeout(load, 300);
  };
  const startFrom = (url: string) => {
    const p = new URL(url).searchParams.get("start");
    return p ? `/start ${p}` : "/start";
  };
  if (!data) return <main><div className="card">Заглушка Telegram выключена (нужно TELEGRAM_FAKE=1).</div></main>;
  return (
    <main style={{ maxWidth: 760, margin: "0 auto" }}>
      <header className="top"><div><h1>Telegram · заглушка</h1><div className="sub">Только для проверки на ПК: настоящий Telegram не используется. Бот @{data.username}.</div></div></header>
      <section className="card stack">
        <div className="lbl"><i className="o" />Открыть ссылку бота от имени человека</div>
        <div style={{ display: "grid", gridTemplateColumns: "120px 1fr", gap: 10 }}>
          <input type="text" value={fromId} onChange={(e) => setFromId(e.target.value)} placeholder="Telegram ID" />
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Имя в Telegram" />
        </div>
        <input type="text" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://t.me/…?start=…" />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="btn p" disabled={!link} onClick={() => send(startFrom(link))}>Открыть ссылку</button>
          <button className="btn" onClick={() => send("/reset")}>Написать боту /reset</button>
        </div>
      </section>
      <section className="card stack">
        <div className="lbl"><i />Сообщения бота · новые сверху</div>
        {data.messages.length === 0 && <div className="dim">Пока ничего</div>}
        {data.messages.map((m, i) => (
          <div key={i} style={{ borderTop: i ? "1px solid #222" : "none", paddingTop: i ? 14 : 0 }}>
            <div className="sub" style={{ marginTop: 0 }}>кому: {m.chatId} · {new Date(m.at).toLocaleTimeString("ru-RU")}</div>
            <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", marginTop: 6 }}>
              {m.text.split(/(https?:\/\/\S+)/).map((part, j) =>
                /^https?:\/\//.test(part)
                  ? part.includes("t.me/")
                    ? <a key={j} href="#" onClick={(e) => { e.preventDefault(); setLink(part); }}>{part}</a>
                    : <a key={j} href={part} target="_blank" rel="noreferrer">{part}</a>
                  : part,
              )}
            </div>
          </div>
        ))}
      </section>
    </main>
  );
}
