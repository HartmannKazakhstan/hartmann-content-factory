#!/usr/bin/env node
// Тикет 25: пробный пост с Видео в Instagram, на Странице Facebook и в Threads из приложения Meta
// в режиме разработки. Без экранов и без зависимостей (Node 22). Запуск на сервере от пользователя content:
//
//   runuser -u content -- node /opt/content-factory/probes/meta-test-post.mjs \
//     --video <файл> --texts <texts.json> [--only fb,ig,threads]
//   Тексты через ИИ (как в Части 4): ... --video <файл> --make-texts <texts.json>  (ffmpeg → gpt-transcribe → gpt-6-luna)
//
// Ключи приложения — из /opt/content-factory/.env (META_APP_ID, META_APP_SECRET, PUBLIC_URL).
// Threads App ID/Secret — THREADS_APP_ID/THREADS_APP_SECRET из .env, иначе спрашиваются скрытым вводом.
// Токены только в памяти процесса: не печатаются, не пишутся в файлы. Код из адреса возврата вводится скрытно.
// Видео отдаётся Meta по временной ссылке PUBLIC_URL/assets/<случайное имя> и удаляется в конце.
// Журнал без секретов: /opt/content-factory/probes/meta-test-post-<время>.log

import { readFileSync, writeFileSync, copyFileSync, unlinkSync, statSync, appendFileSync, existsSync, readlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";

const ROOT = "/opt/content-factory";
const GRAPH = process.env.GRAPH_VERSION || "v23.0";
const FB = `https://graph.facebook.com/${GRAPH}`;
const TH = "https://graph.threads.net/v1.0";
const LOG = `${ROOT}/probes/meta-test-post-${new Date().toISOString().replace(/[:.]/g, "-")}.log`;

// ---------- аргументы ----------
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const only = new Set((args.only || "fb,ig,threads").split(","));
if (!args.video || !existsSync(args.video)) fail("Нужен --video <путь к файлу>");

// ---------- .env ----------
const env = Object.fromEntries(
  readFileSync(`${ROOT}/.env`, "utf8")
    .split("\n")
    .map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2].trim()]),
);
const PUBLIC_URL = (env.PUBLIC_URL || "https://content.mydash.asia").replace(/\/$/, "");

// ---------- режим «тексты через ИИ» (как будет в Части 4): звук → gpt-transcribe → gpt-6-luna ----------
if (args["make-texts"]) {
  if (!env.OPENAI_API_KEY) fail("В .env нет OPENAI_API_KEY");
  await makeTexts(args["make-texts"]);
  process.exit(0);
}

for (const k of ["META_APP_ID", "META_APP_SECRET"]) if (!env[k]) fail(`В .env нет ${k}`);
// Тексты: --texts <json {fb, ig, threads}> (из --make-texts) или один --text-file / --text на все Площадки.
let texts;
if (args.texts) {
  const j = JSON.parse(readFileSync(args.texts, "utf8"));
  texts = { fb: j.fb, ig: j.ig, threads: j.threads };
}
else {
  const one = args["text-file"] ? readFileSync(args["text-file"], "utf8").trim() : (args.text || "").trim();
  texts = { fb: one, ig: one, threads: one };
}
for (const p of only) if (!texts[p]?.trim()) fail(`Нет текста для ${p}`);
const text = texts.fb || texts.ig || texts.threads;

async function makeTexts(out) {
  const mp3 = `${out}.audio.mp3`;
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", args.video, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", mp3]);
  const form = new FormData();
  form.set("model", env.OPENAI_TRANSCRIBE_MODEL || "gpt-transcribe");
  form.set("file", new Blob([readFileSync(mp3)], { type: "audio/mpeg" }), "audio.mp3");
  const tr = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.OPENAI_API_KEY}` },
    body: form,
  }).then((r) => r.json());
  unlinkSync(mp3);
  if (tr.error) fail(`Расшифровка: ${tr.error.message}`);
  const transcript = (tr.text || "").trim();
  const prompt = [
    "Ты пишешь тексты публикаций для соцсетей компании Hartmann Kazakhstan (оборудование для автосервиса, чип-тюнинг, диагностика; аудитория — автосервисы и автовладельцы Казахстана и СНГ). Язык — русский.",
    "По расшифровке звука короткого вертикального видео напиши три текста:",
    "Все тексты КОРОТКИЕ: одно-два предложения, без длинных абзацев.",
    "ig — подпись к Reels в Instagram: 1–2 предложения и 3–4 хештега, до 250 знаков;",
    "fb — описание Reels на Странице Facebook: 1–2 предложения и 2–3 хештега, до 250 знаков;",
    "threads — пост в Threads: одно предложение, максимум 1 хештег, до 150 знаков.",
    "Не выдумывай фактов, цен и характеристик, которых нет в расшифровке. Если речи нет или она неразборчива — пиши нейтрально о компании.",
    'Ответ — только JSON вида {"ig":"…","fb":"…","threads":"…"}.',
    "",
    `Расшифровка: ${transcript || "(речи нет)"}`,
  ].join("\n");
  const r = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${env.OPENAI_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ model: env.OPENAI_TEXT_MODEL || "gpt-6-luna", input: prompt, text: { format: { type: "json_object" } } }),
  }).then((x) => x.json());
  if (r.error) fail(`Тексты: ${r.error.message}`);
  const outText = r.output_text ?? (r.output || []).flatMap((o) => o.content || []).map((c) => c.text || "").join("");
  const j = JSON.parse(outText);
  const result = { transcript, ig: j.ig, fb: j.fb, threads: j.threads, models: { transcribe: tr.model || "gpt-transcribe", text: r.model }, usage: r.usage };
  writeFileSync(out, JSON.stringify(result, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(result, null, 2));
}

// ---------- журнал ----------
const SECRET_VALUES = () => [env.META_APP_SECRET, env.THREADS_APP_SECRET, ...tokens].filter((v) => v && v.length > 8);
const tokens = [];
function redact(s) {
  let out = String(s);
  for (const v of SECRET_VALUES()) out = out.split(v).join("<скрыто>");
  return out.replace(/access_token=[^&\s"]+/g, "access_token=<скрыто>").replace(/code=[^&\s"]+/g, "code=<скрыто>");
}
function log(step, data = {}) {
  const line = redact(JSON.stringify({ t: new Date().toISOString(), step, ...data }));
  appendFileSync(LOG, line + "\n", { mode: 0o600 });
  console.log(redact(`· ${step} ${Object.keys(data).length ? JSON.stringify(data) : ""}`));
}
function fail(msg) {
  console.error(msg);
  process.exit(2);
}

// ---------- ввод ----------
function ask(prompt, { hidden = false } = {}) {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    let buf = "";
    if (hidden && stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (ch) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") {
          stdin.removeListener("data", onData);
          if (hidden && stdin.isTTY) stdin.setRawMode(false);
          stdin.pause();
          process.stdout.write(hidden ? " [принято]\n" : "\n");
          return resolve(buf.trim());
        }
        if (c === "\u0003") process.exit(130);
        if (c === "\u007f") buf = buf.slice(0, -1);
        else buf += c;
      }
      if (!hidden) process.stdout.write(ch);
    };
    stdin.on("data", onData);
  });
}

// ---------- HTTP ----------
async function call(method, url, params = {}, { headers = {}, body } = {}) {
  const u = new URL(url);
  let reqBody = body;
  if (method === "GET") for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  else if (!body) reqBody = new URLSearchParams(params);
  const res = await fetch(u, { method, headers, body: reqBody, signal: AbortSignal.timeout(300_000) });
  const txt = await res.text();
  let json;
  try {
    json = JSON.parse(txt);
  } catch {
    json = { raw: txt.slice(0, 500) };
  }
  if (!res.ok || json.error) {
    const e = json.error || {};
    const err = new Error(e.message || `HTTP ${res.status}`);
    err.meta = {
      http: res.status,
      message: e.message,
      type: e.type,
      code: e.code,
      error_subcode: e.error_subcode,
      error_user_title: e.error_user_title,
      error_user_msg: e.error_user_msg,
      fbtrace_id: e.fbtrace_id,
      raw: json.raw,
    };
    throw err;
  }
  return json;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = () => randomBytes(12).toString("hex");

function codeFrom(pasted, wantState) {
  let u;
  try {
    u = new URL(pasted);
  } catch {
    throw new Error("Это не адрес. Нужно скопировать адрес из строки браузера целиком.");
  }
  const err = u.searchParams.get("error_description") || u.searchParams.get("error_message") || u.searchParams.get("error");
  if (err) throw Object.assign(new Error(`Отказ во входе: ${err}`), { meta: { oauth_error: err, reason: u.searchParams.get("error_reason") } });
  if (u.searchParams.get("state") !== wantState) throw new Error("state не совпал — откройте ссылку входа заново");
  const code = (u.searchParams.get("code") || "").replace(/#_$/, "");
  if (!code) throw new Error("В адресе нет code");
  return code;
}

// ---------- видео по временной ссылке ----------
function videoInfo(file) {
  try {
    const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_name,width,height,r_frame_rate", "-of", "json", file], { encoding: "utf8" });
    const j = JSON.parse(out);
    const v = j.streams.find((s) => s.width) || {};
    const a = j.streams.find((s) => !s.width) || {};
    return { duration: Number(j.format.duration), width: v.width, height: v.height, vcodec: v.codec_name, fps: v.r_frame_rate, acodec: a.codec_name };
  } catch {
    return {};
  }
}
const assetsDir = path.join(ROOT, "app", "dist", "public", "assets");
const pubName = `probe-${randomBytes(16).toString("hex")}${path.extname(args.video).toLowerCase() || ".mp4"}`;
const pubPath = path.join(assetsDir, pubName);
const videoUrl = `${PUBLIC_URL}/assets/${pubName}`;
function cleanup() {
  try {
    if (existsSync(pubPath)) unlinkSync(pubPath);
  } catch {}
}
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));

// ---------- площадки ----------
async function metaLogin() {
  const st = state();
  const redirect = `${PUBLIC_URL}/oauth/meta/callback`;
  const q = new URLSearchParams({ client_id: env.META_APP_ID, redirect_uri: redirect, state: st, response_type: "code" });
  if (env.META_LOGIN_CONFIG_ID) q.set("config_id", env.META_LOGIN_CONFIG_ID);
  else q.set("scope", "pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,business_management");
  console.log(`\n1) Вход Facebook (Страница + Instagram). Откройте в браузере:\n\n${`https://www.facebook.com/${GRAPH}/dialog/oauth?${q}`}\n`);
  console.log("   Разрешите доступ к Странице «Оборудование для автосервиса» и Instagram @hartmann.kz.");
  console.log("   Браузер откроет content.mydash.asia/oauth/meta/callback… — скопируйте адрес из строки браузера целиком.");
  const code = codeFrom(await ask("   Вставьте адрес (ввод скрыт) и Enter: ", { hidden: true }), st);
  const t = await call("GET", `${FB}/oauth/access_token`, { client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, redirect_uri: redirect, code });
  tokens.push(t.access_token);
  const dbg = await call("GET", `${FB}/debug_token`, { input_token: t.access_token, access_token: `${env.META_APP_ID}|${env.META_APP_SECRET}` });
  log("meta.login", { type: dbg.data?.type, app: dbg.data?.application, scopes: dbg.data?.scopes, granular: dbg.data?.granular_scopes, expires_at: dbg.data?.expires_at });
  const acc = await call("GET", `${FB}/me/accounts`, { fields: "id,name,access_token,tasks,instagram_business_account{id,username}", access_token: t.access_token });
  for (const p of acc.data || []) tokens.push(p.access_token);
  log("meta.pages", { pages: (acc.data || []).map((p) => ({ id: p.id, name: p.name, tasks: p.tasks, ig: p.instagram_business_account })) });
  let page = (acc.data || [])[0];
  if ((acc.data || []).length > 1) {
    const n = Number(await ask(`   Страниц несколько (${acc.data.map((p, i) => `${i + 1} — ${p.name}`).join("; ")}). Номер: `));
    page = acc.data[n - 1];
  }
  if (!page) throw new Error("Вход прошёл, но Страниц не видно — при входе не выбрана Страница");
  return { userToken: t.access_token, page };
}

async function threadsLogin() {
  const id = env.THREADS_APP_ID || (await ask("\n   Threads App ID (не секрет, ввод виден): "));
  const secret = env.THREADS_APP_SECRET || (await ask("   Threads App Secret (ввод скрыт): ", { hidden: true }));
  tokens.push(secret);
  const st = state();
  const redirect = `${PUBLIC_URL}/oauth/threads/callback`;
  const q = new URLSearchParams({ client_id: id, redirect_uri: redirect, scope: "threads_basic,threads_content_publish", response_type: "code", state: st });
  console.log(`\n2) Вход Threads (hartmann.kz). Откройте в браузере:\n\n${`https://threads.net/oauth/authorize?${q}`}\n`);
  console.log("   После «Разрешить» скопируйте адрес content.mydash.asia/oauth/threads/callback… целиком.");
  const code = codeFrom(await ask("   Вставьте адрес (ввод скрыт) и Enter: ", { hidden: true }), st);
  const t = await call("POST", "https://graph.threads.net/oauth/access_token", { client_id: id, client_secret: secret, grant_type: "authorization_code", redirect_uri: redirect, code });
  tokens.push(t.access_token);
  const me = await call("GET", `${TH}/me`, { fields: "id,username", access_token: t.access_token });
  log("threads.login", { user: me.username, id: me.id });
  return { token: t.access_token, userId: me.id }; // user_id в ответе — число больше 2^53, JSON.parse его округляет
}

async function postFacebook({ page }, info) {
  const pt = page.access_token;
  const size = statSync(args.video).size;
  const asReel = !info.duration || (info.duration >= 3 && info.duration <= 90);
  if (asReel) {
    const start = await call("POST", `${FB}/${page.id}/video_reels`, { upload_phase: "start", access_token: pt });
    log("fb.reels.start", { video_id: start.video_id });
    const up = await call("POST", `https://rupload.facebook.com/video-upload/${GRAPH}/${start.video_id}`, {}, {
      headers: { Authorization: `OAuth ${pt}`, offset: "0", file_size: String(size) },
      body: readFileSync(args.video),
    });
    log("fb.reels.upload", up);
    const fin = await call("POST", `${FB}/${page.id}/video_reels`, { upload_phase: "finish", video_id: start.video_id, video_state: "PUBLISHED", description: texts.fb, access_token: pt });
    log("fb.reels.finish", fin);
    for (let i = 0; i < 60; i++) {
      const s = await call("GET", `${FB}/${start.video_id}`, { fields: "status,permalink_url", access_token: pt });
      const vs = s.status?.video_status;
      if (vs === "ready" || s.status?.publishing_phase?.status === "complete") {
        log("fb.done", { video_id: start.video_id, status: s.status, permalink: s.permalink_url && `https://www.facebook.com${s.permalink_url}` });
        return;
      }
      if (vs === "error") throw Object.assign(new Error("Facebook: обработка Видео завершилась ошибкой"), { meta: s.status });
      await sleep(10_000);
    }
    log("fb.timeout", { note: "Видео ещё обрабатывается — проверьте Страницу вручную" });
  } else {
    const r = await call("POST", `https://graph-video.facebook.com/${GRAPH}/${page.id}/videos`, { file_url: videoUrl, description: texts.fb, access_token: pt });
    log("fb.videos", { id: r.id, note: "длиннее 90 с — обычное видео Страницы" });
  }
}

async function postInstagram({ userToken, page }) {
  const ig = page.instagram_business_account?.id;
  if (!ig) throw new Error("У Страницы не виден Instagram (instagram_business_account) — при входе не выбран @hartmann.kz");
  const c = await call("POST", `${FB}/${ig}/media`, { media_type: "REELS", video_url: videoUrl, caption: texts.ig, share_to_feed: "true", access_token: userToken });
  log("ig.container", { id: c.id });
  for (let i = 0; i < 60; i++) {
    const s = await call("GET", `${FB}/${c.id}`, { fields: "status_code,status", access_token: userToken });
    if (s.status_code === "FINISHED") break;
    if (s.status_code === "ERROR" || s.status_code === "EXPIRED") throw Object.assign(new Error(`Instagram: контейнер ${s.status_code}`), { meta: s });
    if (i === 59) throw new Error("Instagram: контейнер не готов за 10 мин");
    await sleep(10_000);
  }
  const p = await call("POST", `${FB}/${ig}/media_publish`, { creation_id: c.id, access_token: userToken });
  const m = await call("GET", `${FB}/${p.id}`, { fields: "permalink", access_token: userToken });
  log("ig.done", { media_id: p.id, permalink: m.permalink });
}

async function postThreads({ token, userId }) {
  if ([...texts.threads].length > 500) log("threads.warn", { note: "текст длиннее 500 знаков — Threads может отказать" });
  const c = await call("POST", `${TH}/${userId}/threads`, { media_type: "VIDEO", video_url: videoUrl, text: texts.threads, access_token: token });
  log("threads.container", { id: c.id });
  for (let i = 0; i < 60; i++) {
    const s = await call("GET", `${TH}/${c.id}`, { fields: "status,error_message", access_token: token });
    if (s.status === "FINISHED") break;
    if (s.status === "ERROR" || s.status === "EXPIRED") throw Object.assign(new Error(`Threads: контейнер ${s.status}`), { meta: s });
    if (i === 59) throw new Error("Threads: контейнер не готов за 10 мин");
    await sleep(10_000);
  }
  const p = await call("POST", `${TH}/${userId}/threads_publish`, { creation_id: c.id, access_token: token });
  const m = await call("GET", `${TH}/${p.id}`, { fields: "permalink", access_token: token });
  log("threads.done", { media_id: p.id, permalink: m.permalink });
}

// ---------- ход пробы ----------
async function step(name, fn) {
  try {
    return await fn();
  } catch (e) {
    log(`${name}.ERROR`, { error: e.message, meta: e.meta });
    return undefined;
  }
}

const info = videoInfo(args.video);
log("start", { graph: GRAPH, only: [...only], video: path.basename(args.video), bytes: statSync(args.video).size, info, text_chars: Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, [...(v || "")].length])) });
if (env.META_LOGIN_CONFIG_ID) log("meta.config_id", { used: true });

const meta = only.has("fb") || only.has("ig") ? await step("meta.login", metaLogin) : undefined;
const threads = only.has("threads") ? await step("threads.login", threadsLogin) : undefined;

if (only.has("ig") || only.has("threads") || (info.duration > 90 && only.has("fb"))) {
  copyFileSync(args.video, pubPath);
  const h = await fetch(videoUrl, { method: "HEAD" }).catch((e) => ({ status: String(e) }));
  log("public_url", { status: h.status, type: h.headers?.get?.("content-type"), dist: readlinkSync(path.join(ROOT, "app", "dist")) });
}

if (meta && only.has("fb")) await step("fb", () => postFacebook(meta, info));
if (meta && only.has("ig")) await step("ig", () => postInstagram(meta));
if (threads) await step("threads", () => postThreads(threads));

cleanup();
log("end", { log: LOG });
process.exit(0);
