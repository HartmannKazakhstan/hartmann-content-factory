// Служба content-worker: тексты, Публикации, превью, Резервные копии, хранение, мониторинг сервера.
import { loadConfig } from "./config.ts";
import { migrate, openDb } from "./db/index.ts";
import { createCtx } from "./services/create-ctx.ts";
import { cleanupOld } from "./services/audit.ts";
import { enqueueOrphans, resetStaleJobs, runNextTextJob } from "./services/texts.ts";
import { recordChecks, runChecks, systemProbe, workerChecks } from "./services/monitor.ts";
import { resetStalePublications, runNextPublication } from "./services/publications.ts";
import { renewAccess } from "./services/platforms.ts";
import { PLATFORMS, type Platform } from "./domain/types.ts";
import { makeMissingThumbs } from "./services/thumbs.ts";
import { backupTick } from "./services/backup.ts";
import { statsTick } from "./services/stats.ts";
import { reportsTick } from "./services/reports.ts";
import { cleanupDigests, resetStaleDigestJobs, runNextDigestJob } from "./services/digest-scenarios.ts";
import { digestSchedule, resetStaleDigests, runNextDigest } from "./services/digests.ts";
import { deleteOldVideoFiles } from "./services/storage.ts";
import { cleanupNotes, noteReminders, resetStaleScenarioJobs, runNextScenarioJob } from "./services/notes.ts";
import { resetStaleHitJobs, runNextHitJob } from "./services/hit-scenarios.ts";

const config = loadConfig();
const db = openDb(config.databasePath);
migrate(db);
const ctx = createCtx(config, db);
console.log(`content-worker ${config.buildId} запущен`);

const hourly = () => {
  try {
    const r = cleanupOld(ctx);
    if (r.audit) console.log(`Журнал действий: удалено записей старше года — ${r.audit}`);
  } catch (e) {
    console.error("чистка не удалась", e);
  }
};
hourly();
const timers = [setInterval(hourly, 3600_000)];

// Тексты публикации (тикет 28): очередь text_jobs в базе, по одной задаче за раз.
const stale = resetStaleJobs(ctx);
if (stale) console.log(`тексты: возвращено в очередь задач после перезапуска — ${stale}`);
const orphans = enqueueOrphans(ctx);
if (orphans) console.log(`тексты: поставлено в очередь Видео, ждавших текстов, — ${orphans}`);
let textsBusy = false;
const texts = async () => {
  if (textsBusy) return;
  textsBusy = true;
  try {
    while (await runNextTextJob(ctx)) {
      /* следующая задача */
    }
  } catch (e) {
    console.error("тексты: сбой очереди", e);
  } finally {
    textsBusy = false;
  }
};
timers.push(setInterval(texts, 3000));

// Заметки (тикет 46): очередь Сценариев, напоминания «Пора снимать» и в день события, хранение год.
const staleScen = resetStaleScenarioJobs(ctx) + resetStaleHitJobs(ctx) + resetStaleDigestJobs(ctx);
if (staleScen) console.log(`сценарии: возвращено в очередь после перезапуска — ${staleScen}`);
let scenBusy = false;
const scenarios = async () => {
  if (scenBusy) return;
  scenBusy = true;
  try {
    // Заметки первыми: их ждёт человек. Наши хиты (тикет 47) и Подборка (тикет 41) — следом.
    while ((await runNextScenarioJob(ctx)) || (await runNextHitJob(ctx)) || (await runNextDigestJob(ctx))) {
      /* следующая задача */
    }
  } catch (e) {
    console.error("сценарии: сбой очереди", e);
  } finally {
    scenBusy = false;
  }
};
timers.push(setInterval(scenarios, 3000));
let remindBusy = false;
const reminders = async () => {
  if (remindBusy) return;
  remindBusy = true;
  try {
    for (const line of await noteReminders(ctx)) console.log(`заметки: ${line}`);
  } catch (e) {
    console.error("заметки: напоминания не прошли", e);
  } finally {
    remindBusy = false;
  }
};
const notesHourly = () => {
  try {
    const n = cleanupNotes(ctx);
    if (n) console.log(`заметки: удалено прошедших больше года назад без Видео — ${n}`);
    const d = cleanupDigests(ctx);
    if (d) console.log(`подборка: удалено выпусков старше года — ${d}`);
  } catch (e) {
    console.error("заметки и подборка: чистка не удалась", e);
  }
};
timers.push(setTimeout(reminders, 15_000), setInterval(reminders, 60_000), setTimeout(notesHourly, 50_000), setInterval(notesHourly, 3600_000));

// Публикации (тикет 30): по одной на Площадку за раз, Площадки — параллельно. Раз в 15 с.
const stalePubs = resetStalePublications(ctx);
if (stalePubs) console.log(`публикации: возвращено в очередь после перезапуска — ${stalePubs}`);
// Публикации создаются только при Одобрении (approval.ts, texts.ts). Старые одобренные Видео сами не выходят.
const pubBusy = new Set<Platform>();
const publish = () => {
  for (const p of PLATFORMS) {
    if (pubBusy.has(p)) continue;
    pubBusy.add(p);
    (async () => {
      try {
        while (await runNextPublication(ctx, p)) {
          /* следующая Публикация этой Площадки */
        }
      } catch (e) {
        console.error(`публикации ${p}: сбой очереди`, e);
      } finally {
        pubBusy.delete(p);
      }
    })();
  }
};
timers.push(setInterval(publish, 15_000));
setTimeout(publish, 3000);

// Превью Видео (тикет 44): кадры новых версий и Видео, загруженных раньше, — раз в минуту, по одному.
let thumbsBusy = false;
const thumbs = async () => {
  if (thumbsBusy) return;
  thumbsBusy = true;
  try {
    const n = await makeMissingThumbs(ctx);
    if (n) console.log(`превью: сделано кадров — ${n}`);
  } catch (e) {
    console.error("превью: сбой", e);
  } finally {
    thumbsBusy = false;
  }
};
timers.push(setTimeout(thumbs, 10_000), setInterval(thumbs, 60_000));

// Доступ к Площадкам (тикет 30): продление Threads и Instagram, предупреждение за 7 дней — раз в час.
const renew = async () => {
  try {
    const r = await renewAccess(ctx);
    if (r.length) console.log(`доступ к Площадкам: ${r.join("; ")}`);
  } catch (e) {
    console.error("доступ к Площадкам: проверка не удалась", e);
  }
};
timers.push(setTimeout(renew, 30_000), setInterval(renew, 3600_000));

// Резервные копии (тикет 33): ночная в 03:00 по Астане (пропущенная — при запуске), раз в месяц — проверка.
let backupBusy = false;
const backups = async () => {
  if (backupBusy) return;
  backupBusy = true;
  try {
    for (const line of await backupTick(ctx)) console.log(`копии: ${line}`);
  } catch (e) {
    console.error("копии: сбой", e);
  } finally {
    backupBusy = false;
  }
};
timers.push(setTimeout(backups, 20_000), setInterval(backups, 60_000));

// Цифры аналитики (тикет 36): раз в сутки с 05:00 по Астане (пропущенные — при запуске), Площадки по очереди.
let statsBusy = false;
const stats = async () => {
  if (statsBusy) return;
  statsBusy = true;
  try {
    for (const line of await statsTick(ctx)) console.log(`аналитика: ${line}`);
  } catch (e) {
    console.error("аналитика: сбой", e);
  } finally {
    statsBusy = false;
  }
};
timers.push(setTimeout(stats, 90_000), setInterval(stats, 60_000));

// Отчёты (тикет 37): выпуск по времени из Настроек и досчёт опоздавших цифр после ночного сбора.
let reportsBusy = false;
const reports = async () => {
  if (reportsBusy) return;
  reportsBusy = true;
  try {
    for (const line of await reportsTick(ctx)) console.log(`отчёты: ${line}`);
  } catch (e) {
    console.error("отчёты: сбой", e);
  } finally {
    reportsBusy = false;
  }
};
timers.push(setTimeout(reports, 120_000), setInterval(reports, 60_000));

// Подборка идей (тикет 40): сбор роликов по очереди digests; раз в N дней выпуск ставится сам (тикет 41).
let digestBusy = false;
const digests = async () => {
  if (digestBusy) return;
  digestBusy = true;
  try {
    let line: string | null;
    while ((line = await runNextDigest(ctx))) console.log(`подборка: ${line}`);
  } catch (e) {
    console.error("подборка: сбой", e);
  } finally {
    digestBusy = false;
  }
};
resetStaleDigests(ctx)
  .then((n) => n && console.log(`подборка: прервано перезапуском выпусков — ${n}`))
  .catch((e) => console.error("подборка: сбой", e));
const digestPlan = () => {
  try {
    const id = digestSchedule(ctx);
    if (id) console.log(`подборка: выпуск №${id} по расписанию`);
  } catch (e) {
    console.error("подборка: расписание", e);
  }
};
timers.push(setInterval(digests, 5000), setInterval(digestPlan, 60_000));

// Хранение (тикет 33): файлы Видео старше срока после Завершено / Отклонено / Отозвано — раз в час.
const storage = async () => {
  try {
    const r = await deleteOldVideoFiles(ctx);
    if (r.files) console.log(`хранение: удалено файлов Видео — ${r.files} (${Math.round(r.bytes / 1024 ** 2)} МБ) у ${r.videos} Видео`);
  } catch (e) {
    console.error("хранение: сбой", e);
  }
};
timers.push(setTimeout(storage, 40_000), setInterval(storage, 3600_000));

// Мониторинг (тикет 24): раз в 5 мин; сбой подтверждается повторной проверкой через 30 с.
if (config.monitor) {
  const probe = systemProbe();
  let running = false;
  const monitor = async () => {
    if (running) return;
    running = true;
    try {
      ctx.secrets.reload(); // токен бота и api_id могли ввести в панели после запуска работника
      const results = await runChecks(() => workerChecks(ctx, probe), 30_000);
      const { alerts } = await recordChecks(ctx, results);
      if (alerts.length) console.log(`мониторинг: ${alerts.join(", ")}`);
    } catch (e) {
      console.error("мониторинг: проверка не удалась", e);
    } finally {
      running = false;
    }
  };
  timers.push(setTimeout(monitor, 60_000), setInterval(monitor, 5 * 60_000));
}

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    timers.forEach((t) => clearInterval(t));
    db.close();
    process.exit(0);
  });
}
