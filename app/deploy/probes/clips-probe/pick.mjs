// Проба 48: ИИ выбирает до 3 Нарезок по 30–60 с по Расшифровке с временем фраз.
// node pick.mjs full-w1.json clips.json [model]
import fs from "node:fs";
const [inFile, out, model = "gpt-6-luna"] = process.argv.slice(2);
const env = fs.readFileSync("/opt/content-factory/.env", "utf8");
const key = env.match(/^OPENAI_API_KEY=(.*)$/m)?.[1]?.trim().replace(/^"|"$/g, "");
const tr = JSON.parse(fs.readFileSync(inFile, "utf8"));
const segs = tr.segments.map((s, i) => ({ i, start: +s.start.toFixed(1), end: +s.end.toFixed(1), text: s.text.trim() }));
const lines = segs.map((s) => `[${s.i}] ${s.start}–${s.end} с: ${s.text}`).join("\n");

const system = "Ты монтажёр коротких вертикальных роликов для Hartmann Kazakhstan (продажа оборудования для автосервиса и спецтехники). Отвечай строго по схеме.";
const prompt = `Ниже Расшифровка длинного видео по фразам: [номер] начало–конец в секундах: текст.
Выбери до 3 самых интересных законченных кусков для Reels/Shorts/TikTok.
Правила:
- кусок — это подряд идущие фразы с first по last включительно; длина (конец last − начало first) от 30 до 60 секунд;
- кусок понятен без остального видео: начинается с начала мысли, кончается концом мысли;
- первые секунды цепляют (факт, цифра, необычное);
- куски не пересекаются;
- к каждому — заголовок на экран: 2–5 слов, по-русски, без кавычек и эмодзи, без кликбейта.

${lines}`;

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["clips"],
  properties: {
    clips: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["first", "last", "title", "why"],
        properties: { first: { type: "integer" }, last: { type: "integer" }, title: { type: "string" }, why: { type: "string" } },
      },
    },
  },
};

const t0 = Date.now();
const res = await fetch("https://api.openai.com/v1/responses", {
  method: "POST",
  headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
  body: JSON.stringify({ model, input: [{ role: "system", content: system }, { role: "user", content: prompt }], text: { format: { type: "json_schema", name: "clips", schema, strict: true } } }),
});
const body = await res.json();
if (!res.ok) throw new Error(JSON.stringify(body).slice(0, 500));
const txt = body.output.find((o) => o.type === "message").content.find((c) => c.type === "output_text").text;
const picked = JSON.parse(txt).clips.slice(0, 3);
const clips = picked.map((c) => {
  const a = segs[c.first], b = segs[c.last];
  const start = a.start, end = b.end;
  return { ...c, start, end, dur: +(end - start).toFixed(1), ok: end - start >= 30 && end - start <= 60, text: segs.slice(c.first, c.last + 1).map((s) => s.text).join(" ") };
});
fs.writeFileSync(out, JSON.stringify({ model, ms: Date.now() - t0, usage: body.usage, clips }, null, 2));
for (const c of clips) console.log(`${c.ok ? "ok " : "!! "} ${c.start}–${c.end} (${c.dur} с) «${c.title}» — ${c.why}`);
console.log(JSON.stringify({ ms: Date.now() - t0, usage: body.usage }));
