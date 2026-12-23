// Проба 48: заголовок Нарезки в две строки, как в образце («ЧТО МОЖЕТ СДЕЛАТЬ» / «EXPERT 391»).
// node retitle.mjs clips.json [model] — дописывает top и main к каждой Нарезке.
import fs from "node:fs";
const [file, model = "gpt-6-luna"] = process.argv.slice(2);
const env = fs.readFileSync("/opt/content-factory/.env", "utf8");
const key = env.match(/^OPENAI_API_KEY=(.*)$/m)?.[1]?.trim().replace(/^"|"$/g, "");
const data = JSON.parse(fs.readFileSync(file, "utf8"));
const prompt = `Для каждой Нарезки вертикального видео сделай заголовок на экран в две строки:
- top: 2–4 слова, вводная часть (например «что может сделать», «как делают», «зачем нужен»);
- main: 1–3 слова, главное — то, о чём кусок (предмет, цифра, название), крупно.
По-русски, без кавычек, эмодзи и кликбейта. Только то, что есть в тексте куска.

${data.clips.map((c, i) => `#${i}: ${c.text}`).join("\n\n")}`;
const schema = { type: "object", additionalProperties: false, required: ["titles"], properties: { titles: { type: "array", items: { type: "object", additionalProperties: false, required: ["n", "top", "main"], properties: { n: { type: "integer" }, top: { type: "string" }, main: { type: "string" } } } } } };
const res = await fetch("https://api.openai.com/v1/responses", {
  method: "POST",
  headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
  body: JSON.stringify({ model, input: [{ role: "system", content: "Ты монтажёр коротких роликов Hartmann Kazakhstan. Отвечай строго по схеме." }, { role: "user", content: prompt }], text: { format: { type: "json_schema", name: "titles", schema, strict: true } } }),
});
const body = await res.json();
if (!res.ok) throw new Error(JSON.stringify(body).slice(0, 400));
const txt = body.output.find((o) => o.type === "message").content.find((c) => c.type === "output_text").text;
for (const t of JSON.parse(txt).titles) Object.assign(data.clips[t.n], { top: t.top, main: t.main });
fs.writeFileSync(file, JSON.stringify(data, null, 2));
for (const c of data.clips) console.log(`${c.top} / ${c.main}`);
