#!/usr/bin/env node
// Тикет 39 «Проба сборщиков apidojo»: пробные запуски сборщиков роликов TikTok и Instagram на Apify.
// Тратит кредит Apify: у каждого случая свой предел роликов и суммы (maxTotalChargeUsd).
// Токен читается из /opt/content-factory/.env, уходит только в api.apify.com и в вывод не попадает.
// Запуск без копирования файла: ssh root@VPS 'node --input-type=module - <случай>' < apify-probe.mjs > итог.json
// Случай `limits` ничего не запускает: показывает только расход кредита за месяц.
import { readFileSync } from "node:fs";

const WORD = "чип тюнинг";
const TAG = "чиптюнинг";
const CASES = {
  "dojo-tt-word": ["apidojo/tiktok-scraper", 0.004, { keywords: [WORD], dateRange: "THIS_WEEK", sortType: "RELEVANCE", maxItems: 10 }],
  "dojo-tt-word2": ["apidojo/tiktok-scraper", 0.004, { keywords: ["chip tuning"], dateRange: "THIS_WEEK", maxItems: 10 }], // повтор: «чип тюнинг» дал 0
  "dojo-tt-tag": ["apidojo/tiktok-scraper", 0.004, { hashtags: [TAG], maxItems: 10 }],
  "dojo-ig-word": ["apidojo/instagram-scraper", 0.006, { keywords: [WORD], until: "7 days", maxItems: 10 }],
  "dojo-ig-tag": ["apidojo/instagram-scraper", 0.006, { startUrls: [`https://www.instagram.com/explore/tags/${encodeURIComponent(TAG)}`], getReels: true, until: "7 days", maxItems: 10 }],
  "alt-tt-word": ["xmolodtsov/tiktok-search-scraper", 0.007, { keywords: [WORD], dateRange: "THIS_WEEK", maxItems: 20 }],
  "alt-tt-tag": ["xmolodtsov/tiktok-search-scraper", 0.004, { keywords: [`#${TAG}`], dateRange: "THIS_WEEK", maxItems: 10 }],
  "alt-ig-word": ["seemuapps/instagram-keyword-posts-scraper", 0.08, { keywords: [WORD], maxPostsPerKeyword: 20, dateFrom: "7 days" }],
  "alt-ig-tag": ["scrapesmith/instagram-hashtag-scraper", 0.006, { hashtags: [TAG], maxResultsPerHashtag: 10 }],
};

const token = readFileSync("/opt/content-factory/.env", "utf8").match(/^APIFY_TOKEN=["']?([^"'\r\n]+)/m)?.[1];
if (!token) throw new Error("APIFY_TOKEN не задан");
async function api(path, init = {}) {
  const r = await fetch(`https://api.apify.com/v2/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
  const body = await r.json();
  if (!r.ok) throw new Error(`Apify HTTP ${r.status}: ${body?.error?.message}`.split(token).join("<secret>"));
  return body.data ?? body;
}
const limits = async () => {
  const l = await api("users/me/limits");
  return { cycle: l.monthlyUsageCycle, usedUsd: l.current?.monthlyUsageUsd, maxUsd: l.limits?.maxMonthlyUsageUsd };
};

const name = process.argv[2];
if (name === "limits") {
  console.log(JSON.stringify(await limits()));
} else {
  const c = CASES[name];
  if (!c) throw new Error(`Случаи: limits, ${Object.keys(CASES).join(", ")}`);
  const [actor, capUsd, input] = c;
  let run = await api(`acts/${actor.replace("/", "~")}/runs?${new URLSearchParams({ maxTotalChargeUsd: String(capUsd), timeout: "240", waitForFinish: "60" })}`, { method: "POST", body: JSON.stringify(input) });
  while (["READY", "RUNNING", "TIMING-OUT", "ABORTING"].includes(run.status)) run = await api(`actor-runs/${run.id}?waitForFinish=60`);
  await new Promise((r) => setTimeout(r, 5000)); // списание появляется с задержкой
  run = await api(`actor-runs/${run.id}`);
  const items = await api(`datasets/${run.defaultDatasetId}/items?limit=50`);
  console.log(JSON.stringify({
    name, actor, input, at: new Date().toISOString(), status: run.status, message: run.statusMessage,
    seconds: run.stats?.runTimeSecs, usd: run.usageTotalUsd, events: run.chargedEventCounts, limits: await limits(), items,
  }));
}
