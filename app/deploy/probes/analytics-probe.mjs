#!/usr/bin/env node
// Тикет 35 «Проба полей аналитики»: только чтение. Какие цифры из набора тикета 18 реально отдают наши аккаунты.
// Ничего не публикует и не меняет: GET к Graph/Threads/YouTube, обмен refresh token Google на access token,
// GraphQL-запросы (query, не mutation) к Buffer. Ключи — из /opt/content-factory/.env, в вывод не попадают.
// Запуск на сервере без копирования файла: ssh root@VPS 'node --input-type=module -' < analytics-probe.mjs
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const ROOT = process.env.CF_ROOT || "/opt/content-factory";
const env = Object.fromEntries(
  readFileSync(`${ROOT}/.env`, "utf8").split("\n").filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")]; }),
);
const SECRETS = Object.entries(env).filter(([k, v]) => /TOKEN|SECRET|KEY|HASH/.test(k) && v.length > 8).map(([, v]) => v);
const redact = (s) => { let o = String(s); for (const v of SECRETS) o = o.split(v).join("<secret>"); return o.replace(/access_token=[^&"\s]+/g, "access_token=<secret>"); };
const out = (label, data) => console.log(redact(`\n### ${label}\n${typeof data === "string" ? data : JSON.stringify(data, null, 1)}`).slice(0, 6000));

const db = new DatabaseSync(`${ROOT}/data/content-factory.db`, { readOnly: true });
const conn = Object.fromEntries(db.prepare("SELECT platform, account_id, extra FROM platform_connections").all().map((r) => [r.platform, r]));
const pubs = db.prepare("SELECT platform, external_id, url, published_at, status FROM publications WHERE external_id IS NOT NULL ORDER BY id DESC").all();

async function get(url, headers = {}) {
  const r = await fetch(url, { headers });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text.slice(0, 500); }
  return { status: r.status, body };
}
const day = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const unix = (n) => Math.floor((Date.now() - n * 864e5) / 1000);
const only = (process.argv[2] || "all").split(",");
const want = (p) => only.includes("all") || only.includes(p);

// ---------- Meta: права токенов ----------
const FB = "https://graph.facebook.com/v23.0";
const TH = "https://graph.threads.net/v1.0";
if (want("meta")) {
  const app = `${env.META_APP_ID}|${env.META_APP_SECRET}`;
  for (const name of ["META_USER_TOKEN", "META_PAGE_TOKEN"]) {
    const r = await get(`${FB}/debug_token?${new URLSearchParams({ input_token: env[name], access_token: app })}`);
    const d = r.body?.data ?? r.body;
    out(`debug_token ${name}`, { status: r.status, type: d?.type, is_valid: d?.is_valid, expires_at: d?.expires_at, data_access_expires_at: d?.data_access_expires_at, scopes: d?.scopes, error: d?.error });
  }
}

// ---------- Facebook Страница ----------
if (want("facebook")) {
  const page = conn.facebook.account_id, t = env.META_PAGE_TOKEN;
  out("FB page fields", await get(`${FB}/${page}?${new URLSearchParams({ fields: "name,followers_count,fan_count", access_token: t })}`));
  const metrics = ["page_follows", "page_daily_follows", "page_daily_follows_unique", "page_daily_unfollows_unique",
    "page_media_view", "page_total_media_view_unique", "page_post_engagements", "page_video_views", "page_views_total", "page_fans", "page_fan_removes"];
  for (const m of metrics) {
    const r = await get(`${FB}/${page}/insights?${new URLSearchParams({ metric: m, period: m === "page_follows" || m === "page_fans" ? "day" : "day", since: String(unix(10)), until: String(unix(0)), access_token: t })}`);
    const v = r.body?.data?.[0]?.values;
    out(`FB insights ${m}`, { status: r.status, values: v?.map((x) => [x.end_time?.slice(0, 10), x.value]), error: r.body?.error?.message });
  }
  const posts = await get(`${FB}/${page}/posts?${new URLSearchParams({ fields: "id,created_time,permalink_url", limit: "5", access_token: t })}`);
  out("FB posts", { status: posts.status, data: posts.body?.data, error: posts.body?.error?.message });
  const reels = await get(`${FB}/${page}/video_reels?${new URLSearchParams({ fields: "id,created_time,permalink_url,length", limit: "5", access_token: t })}`);
  out("FB video_reels", { status: reels.status, data: reels.body?.data, error: reels.body?.error?.message });
  const post = posts.body?.data?.[0]?.id;
  if (post) {
    for (const m of ["post_media_view", "post_total_media_view_unique", "post_reactions_by_type_total", "post_clicks", "post_video_avg_time_watched", "post_video_views", "post_impressions", "post_impressions_unique"]) {
      const r = await get(`${FB}/${post}/insights?${new URLSearchParams({ metric: m, access_token: t })}`);
      out(`FB post insights ${m}`, { status: r.status, value: r.body?.data?.[0]?.values, error: r.body?.error?.message });
    }
    out("FB post counters", await get(`${FB}/${post}?${new URLSearchParams({ fields: "shares,comments.summary(true).limit(0),reactions.summary(true).limit(0)", access_token: t })}`));
  }
  const reel = reels.body?.data?.[0]?.id;
  if (reel) {
    const r = await get(`${FB}/${reel}/video_insights?${new URLSearchParams({ access_token: t })}`);
    out("FB reel video_insights", { status: r.status, metrics: r.body?.data?.map((x) => [x.name, x.period, x.values?.[0]?.value]), error: r.body?.error?.message });
  }
}

// ---------- Instagram ----------
if (want("instagram")) {
  const ig = conn.instagram.account_id, t = env.META_USER_TOKEN;
  out("IG profile", await get(`${FB}/${ig}?${new URLSearchParams({ fields: "username,followers_count,follows_count,media_count", access_token: t })}`));
  const tries = [
    { metric: "follower_count", period: "day" },
    { metric: "follows_and_unfollows", period: "day", metric_type: "total_value", breakdown: "follow_type" },
    { metric: "reach", period: "day" },
    { metric: "reach", period: "day", metric_type: "total_value" },
    { metric: "views", period: "day", metric_type: "total_value" },
    { metric: "accounts_engaged", period: "day", metric_type: "total_value" },
    { metric: "total_interactions", period: "day", metric_type: "total_value" },
    { metric: "likes,comments,shares,saves", period: "day", metric_type: "total_value" },
    { metric: "profile_views", period: "day", metric_type: "total_value" },
  ];
  for (const q of tries) {
    const r = await get(`${FB}/${ig}/insights?${new URLSearchParams({ ...q, since: String(unix(7)), until: String(unix(1)), access_token: t })}`);
    out(`IG insights ${JSON.stringify(q)}`, { status: r.status, data: r.body?.data?.map((x) => ({ name: x.name, values: x.values?.map((v) => [v.end_time?.slice(0, 10), v.value]), total: x.total_value })), error: r.body?.error?.message });
  }
  const media = await get(`${FB}/${ig}/media?${new URLSearchParams({ fields: "id,media_type,media_product_type,timestamp,like_count,comments_count,permalink", limit: "5", access_token: t })}`);
  out("IG media", { status: media.status, data: media.body?.data, error: media.body?.error?.message });
  const reel = media.body?.data?.find((m) => m.media_product_type === "REELS") ?? media.body?.data?.[0];
  if (reel) {
    for (const m of ["views", "reach", "likes", "comments", "shares", "saved", "total_interactions", "ig_reels_avg_watch_time", "ig_reels_video_view_total_time", "plays", "impressions"]) {
      const r = await get(`${FB}/${reel.id}/insights?${new URLSearchParams({ metric: m, access_token: t })}`);
      out(`IG media insights ${m} (${reel.media_product_type})`, { status: r.status, value: r.body?.data?.[0]?.values?.[0]?.value, error: r.body?.error?.message });
    }
  }
}

// ---------- Threads ----------
if (want("threads")) {
  const t = env.THREADS_TOKEN;
  const me = await get(`${TH}/me?${new URLSearchParams({ fields: "id,username", access_token: t })}`);
  out("Threads me", me);
  const uid = me.body?.id ?? conn.threads.account_id;
  for (const m of ["views", "likes", "replies", "reposts", "quotes", "clicks", "followers_count"]) {
    const q = { metric: m, access_token: t };
    if (m !== "followers_count") { q.since = String(unix(7)); q.until = String(unix(1)); }
    const r = await get(`${TH}/${uid}/threads_insights?${new URLSearchParams(q)}`);
    const x = r.body?.data?.[0];
    out(`Threads user insights ${m}`, { status: r.status, values: x?.values?.map((v) => [v.end_time?.slice(0, 10), v.value]), total: x?.total_value, error: r.body?.error?.message });
  }
  const posts = await get(`${TH}/${uid}/threads?${new URLSearchParams({ fields: "id,timestamp,media_type,permalink", limit: "5", access_token: t })}`);
  out("Threads posts", { status: posts.status, data: posts.body?.data, error: posts.body?.error?.message });
  const p = posts.body?.data?.[0]?.id;
  if (p) {
    const r = await get(`${TH}/${p}/insights?${new URLSearchParams({ metric: "views,likes,replies,reposts,quotes,shares", access_token: t })}`);
    out("Threads post insights", { status: r.status, data: r.body?.data?.map((x) => [x.name, x.values?.[0]?.value]), error: r.body?.error?.message });
  }
}

// ---------- YouTube ----------
if (want("youtube")) {
  const tr = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: env.GOOGLE_REFRESH_TOKEN, grant_type: "refresh_token" }),
  });
  const tok = (await tr.json()).access_token;
  SECRETS.push(tok);
  const info = await get(`https://oauth2.googleapis.com/tokeninfo?access_token=${tok}`);
  out("YT token scopes", { status: info.status, scope: info.body?.scope });
  const auth = { authorization: `Bearer ${tok}` };
  out("YT channel statistics", await get("https://www.googleapis.com/youtube/v3/channels?part=statistics&mine=true", auth));
  const A = "https://youtubeanalytics.googleapis.com/v2/reports";
  const base = { ids: "channel==MINE", startDate: day(10), endDate: day(0) };
  const r1 = await get(`${A}?${new URLSearchParams({ ...base, dimensions: "day", metrics: "subscribersGained,subscribersLost,views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares" })}`, auth);
  out("YT channel by day", { status: r1.status, headers: r1.body?.columnHeaders?.map((h) => h.name), rows: r1.body?.rows, error: r1.body?.error?.message });
  const vids = pubs.filter((p) => p.platform === "youtube").map((p) => p.external_id);
  for (const v of vids) {
    const r = await get(`${A}?${new URLSearchParams({ ...base, startDate: day(30), dimensions: "video", filters: `video==${v}`, metrics: "views,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained" })}`, auth);
    out(`YT video ${v}`, { status: r.status, headers: r.body?.columnHeaders?.map((h) => h.name), rows: r.body?.rows, error: r.body?.error?.message });
    out(`YT video ${v} Data API`, await get(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${v}`, auth));
  }
}

// ---------- TikTok через Buffer ----------
if (want("tiktok")) {
  const gql = async (query, variables = {}) => {
    const r = await fetch("https://api.buffer.com", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.BUFFER_ACCESS_TOKEN}` }, body: JSON.stringify({ query, variables }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  // Какие поля про цифры есть в схеме Buffer (интроспекция — только чтение).
  const s = await gql("query { __schema { queryType { fields { name } } types { name kind fields { name } } } }");
  const types = s.body?.data?.__schema?.types ?? [];
  out("Buffer query fields", s.body?.data?.__schema?.queryType?.fields?.map((f) => f.name) ?? s.body);
  const hit = types.filter((t) => !t.name.startsWith("__") && (/metric|stat|analytic|insight|engagement/i.test(t.name) || t.fields?.some((f) => /metric|stat|analytic|insight|follower|view|engagement/i.test(f.name))))
    .map((t) => ({ type: t.name, fields: t.fields?.map((f) => f.name).filter((n) => /metric|stat|analytic|insight|follower|view|engagement|like|comment|share|reach/i.test(n)) }));
  out("Buffer types with numbers", hit);
  for (const t of ["Post", "Channel"]) out(`Buffer type ${t}`, types.find((x) => x.name === t)?.fields?.map((f) => f.name));
}
