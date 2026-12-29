// Проверки в браузере (тикет 51): переписывание, сохранение, замена файла, снова на Одобрение.
// Настоящая панель и API, Telegram и ИИ — заглушки (как TELEGRAM_FAKE=1 и AI_FAKE=1), наружу ничего не уходит.
// Работника нет: очередь ИИ запускает сам тест (ai), чтобы поймать и «ИИ пишет», и готовый текст.
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser as Chrome, type BrowserContext, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import type { Platform } from "../src/domain/types.ts";
import { handleUpdate } from "../src/services/bot.ts";
import { getPerson } from "../src/services/people.ts";
import { publicationsOf } from "../src/services/publications.ts";
import { runNextTextJob } from "../src/services/texts.ts";
import { createVideo, currentFile, getVideo } from "../src/services/videos.ts";
import { Browser, installAdmin, linkIn, makeApp, makeCtx, startPayload, tokenFrom, type T } from "../test/helpers.ts";

const PUBLIC = path.resolve("dist/public");
const AI_TEXT = /^Диагностика авто за 5 минут/;
const AI_OTHER = /^Другой вариант/;
const ERZHAN = { id: 7001, first_name: "Ержан" };

let chrome: Chrome;
let t: T;
let app: Awaited<ReturnType<typeof makeApp>>;
let url: string;
let contexts: BrowserContext[];
let admin: Browser;
let erzhan: Browser;

beforeAll(async () => {
  if (!fs.existsSync(path.join(PUBLIC, "index.html"))) throw new Error("Сначала соберите панель: npm run build");
  // Свой браузер не скачиваем: Chrome уже есть и на ПК, и на машине GitHub. Edge — E2E_BROWSER=msedge.
  chrome = await chromium.launch({ channel: process.env.E2E_BROWSER ?? "chrome" });
});
afterAll(() => chrome?.close());

beforeEach(async () => {
  t = makeCtx({ env: { TELEGRAM_BOT_TOKEN: "123:abc" } });
  Object.assign(t.config, { aiFake: true, telegramFake: true, platformsFake: true, publicDir: PUBLIC, cookieSecure: false });
  app = await makeApp(t);
  url = await app.listen({ port: 0, host: "127.0.0.1" });
  contexts = [];
  admin = await installAdmin(t, app);
  const inv = await admin.post("/api/invitations", { role: "operator" });
  await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, `/start ${startPayload(inv.json.link)}`));
  erzhan = new Browser(app);
  await erzhan.post("/api/auth/create-login", { token: tokenFrom(linkIn(t.telegram.lastTo(ERZHAN.id)!.text)!), login: "erzhan", password: "пароль-оператора-1" });
});
afterEach(async () => {
  for (const c of contexts) await c.close();
  await app.close();
});

/** Страница панели от имени человека, который уже вошёл. */
async function open(who: Browser, to: string): Promise<Page> {
  const c = await chrome.newContext({ viewport: { width: 1280, height: 900 }, locale: "ru-RU" });
  contexts.push(c);
  await c.addCookies(Object.entries(who.cookies).map(([name, value]) => ({ name, value: encodeURIComponent(value), url })));
  const page = await c.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(url + to);
  return page;
}
const ai = async () => {
  t.advance(60_000);
  while (await runNextTextJob(t.ctx)) {
    /* очередь */
  }
};
const newVideo = async (platforms: Platform[], time: any = { kind: "now" }) => {
  const file = path.join(t.dir, `${Math.random()}.mov`);
  fs.writeFileSync(file, "видео");
  const id = createVideo(t.ctx, getPerson(t.ctx, 2)!, {
    source: "panel", comment: "Диагностика", choice: { platforms, time },
    file: { path: file, name: "v1.mov", size: 1000, probe: { container: "MOV", videoCodec: "HEVC", width: 1080, height: 1920, durationSec: 20 } },
  }).id;
  await ai();
  return id;
};
const saved = (id: number, p: Platform) => (t.db.prepare("SELECT body FROM video_texts WHERE video_id = ? AND platform = ?").get(id, p) as { body: string }).body;
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name });
const body = (page: Page) => page.locator(".ap-pane textarea");
const step = (page: Page, name: string) => page.locator(".ap-st", { hasText: name }).click();
/** Дождаться текста в поле: экран обновляется сам раз в 3 секунды. */
const shows = (page: Page, text: RegExp | string) => expect.poll(() => body(page).inputValue({ timeout: 1000 }).catch(() => ""), { timeout: 10_000 }).toMatch(text);
const replaceFile = async (page: Page, id: number) => {
  await page.getByRole("link", { name: "Заменить файл" }).click();
  await page.locator("input[type=file]").setInputFiles({ name: "v2.mov", mimeType: "video/quicktime", buffer: Buffer.from("новое видео") });
  await button(page, "Заменить файл").click();
  await page.waitForURL(`${url}/videos/${id}`);
  await expect.poll(() => currentFile(t.ctx, id)!.version).toBe(2);
};

it("«Переписать ИИ» на Одобрении: виден и остаётся новый текст, правка другой Площадки цела", async () => {
  const id = await newVideo(["youtube", "telegram"]);
  const page = await open(admin, `/approval/${id}`);
  await step(page, "YouTube");
  await shows(page, AI_TEXT);
  await body(page).fill("Правка Админа для YouTube");
  await button(page, "Дальше").click();

  await page.getByRole("heading", { name: "Тексты для Telegram" }).waitFor();
  await button(page, "Переписать ИИ").click();
  await page.getByText("ИИ пишет текст").waitFor();
  await ai();
  await shows(page, AI_OTHER);
  // Уход с шага раньше сохранял старый текст поверх нового
  await button(page, "Дальше").click();
  await page.getByRole("heading", { name: /Проверено Площадок/ }).waitFor();
  expect(saved(id, "telegram")).toMatch(AI_OTHER);
  expect(saved(id, "youtube")).toBe("Правка Админа для YouTube");

  // Правка нового текста сохраняется как обычно
  await step(page, "Telegram");
  await body(page).fill("Новый текст с правкой");
  await step(page, "Решение");
  await page.getByRole("heading", { name: /Проверено Площадок/ }).waitFor();
  expect(saved(id, "telegram")).toBe("Новый текст с правкой");
  await button(page, "Одобрить").click();
  await expect.poll(() => getVideo(t.ctx, id)!.status).toBe("approved");
});

it("Доработка: Оператор меняет файл, Админ видит предупреждение и переписывает тексты по новому файлу", async () => {
  const id = await newVideo(["youtube"]);
  await admin.post(`/api/videos/${id}/texts/youtube`, { title: "Старый", body: "Текст по старому файлу", signature: "", hashtags: "" });
  await admin.post(`/api/videos/${id}/rework`, { comment: "Перезапиши звук" });
  const op = await open(erzhan, `/videos/${id}`);
  await replaceFile(op, id);
  await op.getByText("Ждёт Одобрения").first().waitFor();

  const page = await open(admin, `/approval/${id}`);
  await page.getByText("Файл заменён (версия 2)").waitFor();
  await step(page, "YouTube");
  await shows(page, "Текст по старому файлу");
  await step(page, "Видео и время");
  await button(page, "Переписать тексты по новому файлу").click();
  await step(page, "YouTube");
  await page.getByText("ИИ пишет текст").waitFor();
  await ai();
  await shows(page, AI_TEXT);
  await step(page, "Решение");
  await page.getByRole("heading", { name: /Проверено Площадок/ }).waitFor();
  expect(await page.getByText("Файл заменён").count()).toBe(0);
  expect(saved(id, "youtube")).toMatch(AI_TEXT);
});

it("файл заменили, пока страница Одобрения открыта: вслепую не одобрить; прежний текст можно выпустить осознанно", async () => {
  const id = await newVideo(["youtube"]);
  const page = await open(admin, `/approval/${id}`);
  await step(page, "Решение");
  await replaceFile(await open(erzhan, `/videos/${id}`), id);
  await button(page, "Одобрить").click();
  await page.getByText("Файл заменён, сейчас версия 2").waitFor();
  expect(getVideo(t.ctx, id)!.status).toBe("awaiting_approval");
  await page.getByText("«Одобрить» выпустит их как есть").waitFor();
  await button(page, "Одобрить").click();
  await expect.poll(() => getVideo(t.ctx, id)!.status).toBe("approved");
});

it("Доработка без нового файла: Оператор правит текст в карточке и снова отправляет на Одобрение", async () => {
  const id = await newVideo(["telegram"]);
  await admin.post(`/api/videos/${id}/rework`, { comment: "Короче" });
  const page = await open(erzhan, `/videos/${id}`);
  await button(page, "Править тексты").click();
  await page.locator(".pub textarea").fill("Коротко о главном");
  await button(page, "Сохранить").click();
  await page.locator(".pub .txt", { hasText: "Коротко о главном" }).waitFor();
  await button(page, "Снова на Одобрение").click();
  await expect.poll(() => getVideo(t.ctx, id)!.status).toBe("awaiting_approval");
  expect(saved(id, "telegram")).toBe("Коротко о главном");
});

it("карточка: поле правки открыто, а тексты переписали по новому файлу — старая правка не остаётся", async () => {
  const id = await newVideo(["telegram"]);
  const page = await open(erzhan, `/videos/${id}`);
  await replaceFile(page, id);
  await button(page, "Править тексты").click();
  await page.locator(".pub textarea").fill("Старая правка");
  await button(page, "Переписать тексты по новому файлу").click();
  await page.getByText("ИИ пишет…").waitFor();
  await ai();
  await page.locator(".pub .txt", { hasText: "Диагностика авто" }).waitFor();
  expect(await page.locator(".pub textarea").count()).toBe(0);
  expect(saved(id, "telegram")).toMatch(AI_TEXT);
});

it("Режим «сразу»: после замены файла Публикации ждут, «Оставить прежние тексты» возвращает их в план", async () => {
  t.db.exec("UPDATE people SET publish_mode = 'immediate' WHERE id = 2");
  const id = await newVideo(["telegram"], { kind: "exact", at: "2026-12-30T12:00:00Z" });
  expect(publicationsOf(t.ctx, id)).toHaveLength(1);
  const page = await open(erzhan, `/videos/${id}`);
  await replaceFile(page, id);
  await page.getByText("ждёт решения о тексте").waitFor();
  await button(page, "Оставить прежние тексты").click();
  await page.locator(".pub .when", { hasText: "выход" }).waitFor();
  expect(await page.getByText("ждёт решения о тексте").count()).toBe(0);
});
