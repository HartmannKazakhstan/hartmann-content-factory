// Проба 48: расшифровка с временем слов. node transcribe.mjs <audio> <model> <out.json> [lang...]
// Ключ берётся из /opt/content-factory/.env и никуда не печатается.
import fs from "node:fs";
const [audio, model, out, ...langs] = process.argv.slice(2);
const env = fs.readFileSync("/opt/content-factory/.env", "utf8");
const key = env.match(/^OPENAI_API_KEY=(.*)$/m)?.[1]?.trim().replace(/^"|"$/g, "");
if (!key) throw new Error("нет OPENAI_API_KEY");

async function call(fields) {
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(audio)], { type: "audio/mpeg" }), "audio.mp3");
  form.append("model", model);
  for (const [k, v] of fields) form.append(k, v);
  const t0 = Date.now();
  const res = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: form });
  const text = await res.text();
  return { status: res.status, ms: Date.now() - t0, text };
}

const variants = [
  [["response_format", "verbose_json"], ["timestamp_granularities[]", "word"], ["timestamp_granularities[]", "segment"]],
  [["response_format", "verbose_json"]],
  [["response_format", "json"]],
];
for (const v of variants) {
  const fields = [...v];
  if (model === "gpt-transcribe") for (const l of langs.length ? langs : ["ru", "kk"]) fields.push(["languages[]", l]);
  else if (langs[0]) fields.push(["language", langs[0]]);
  const r = await call(fields);
  console.log(JSON.stringify({ model, fields: v.map((x) => x.join("=")), status: r.status, ms: r.ms, head: r.text.slice(0, 300) }));
  if (r.status === 200) {
    fs.writeFileSync(out, r.text);
    const j = JSON.parse(r.text);
    console.log(JSON.stringify({ keys: Object.keys(j), words: j.words?.length ?? 0, segments: j.segments?.length ?? 0, language: j.language ?? j.languages, usage: j.usage }));
    break;
  }
}
