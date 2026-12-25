#!/usr/bin/env node
// Тикет 40: что осталось в Apify от уже оплаченных запусков Подборки. Только чтение (GET): ничего не запускает и не тратит.
// Показывает расход кредита, запуски за сегодня, разбираются ли ответы новым разбором и что нашлось по каждому запросу.
// Токен читается из /opt/content-factory/.env, уходит только в api.apify.com и в вывод не попадает.
// Запуск без копирования файла: ssh root@VPS 'node --input-type=module - [ГГГГ-ММ-ДД]' < apify-check.mjs > итог.json
import { readFileSync } from "node:fs";

const env = process.env.ENV_FILE ?? "/opt/content-factory/.env";
const token = readFileSync(env, "utf8").match(/^APIFY_TOKEN=["']?([^"'\r\n]+)/m)?.[1];
if (!token) throw new Error("APIFY_TOKEN не задан");
const day = process.argv[2] ?? new Date().toISOString().slice(0, 10);

// Разбор панели до и после исправления (app/src/platforms/http.ts).
const parse = (big) => (text) => JSON.parse(text.replace(big, (m, str, n) => (str ? str : `"${n}"`)));
const before = parse(/("(?:[^"\\]|\\.)*")|(-?\d{16,})(?=\s*[,}\]])/g);
const after = parse(/("(?:[^"\\]|\\.)*")|(?<![\d.])(-?\d{16,})(?=\s*[,}\]])/g);
const works = (f, text) => { try { f(text); return true; } catch { return false; } };

async function get(path) {
  const r = await fetch(`https://api.apify.com/v2/${path}`, { headers: { authorization: `Bearer ${token}` } });
  const text = await r.text();
  if (!r.ok) throw new Error(`Apify HTTP ${r.status}: ${text.slice(0, 200)}`.split(token).join("<secret>"));
  const body = JSON.parse(text);
  return { data: body.data ?? body, parsedBefore: works(before, text), parsedAfter: works(after, text) };
}

const l = (await get("users/me/limits")).data;
const cycleStart = l.monthlyUsageCycle?.startAt ?? `${day.slice(0, 8)}01`;
const all = (await get("actor-runs?desc=1&limit=200")).data.items;
const names = new Map();
for (const id of new Set(all.map((r) => r.actId))) {
  const a = (await get(`acts/${id}`)).data;
  names.set(id, `${a.username}/${a.name}`);
}
const perCycle = {};
for (const r of all) if (r.startedAt >= cycleStart) perCycle[names.get(r.actId)] = (perCycle[names.get(r.actId)] ?? 0) + 1;

const runs = [];
for (const x of all.filter((r) => String(r.startedAt).startsWith(day) && /tiktok-search-scraper|instagram-keyword/.test(names.get(r.actId)))) {
  const run = await get(`actor-runs/${x.id}`);
  const set = await get(`datasets/${x.defaultDatasetId}/items?clean=true&limit=1000`);
  const byQuery = {};
  let notices = 0;
  for (const i of set.data) {
    if (i.noResults || i.error || i.recordType === "notice" || i.type === "notice") { notices++; continue; }
    const q = (byQuery[i.keyword || i.inputSource || "?"] ??= { rows: 0, over10k: 0 });
    q.rows++;
    if ((i.views ?? i.playCount ?? 0) >= 10_000) q.over10k++;
  }
  runs.push({
    actor: names.get(x.actId), startedAt: x.startedAt, status: run.data.status, message: run.data.statusMessage, usd: run.data.usageTotalUsd,
    runParsed: { before: run.parsedBefore, after: run.parsedAfter }, itemsParsed: { before: set.parsedBefore, after: set.parsedAfter },
    items: set.data.length, notices, byQuery,
  });
}
console.log(JSON.stringify({ credit: { usedUsd: l.current?.monthlyUsageUsd, maxUsd: l.limits?.maxMonthlyUsageUsd, cycle: l.monthlyUsageCycle }, runsInCycle: perCycle, day, runs }, null, 1));
