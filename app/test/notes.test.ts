// Заметки (тикет 46): голос и текст → Заметка, Сценарии от Claude, «Пора снимать», права, привязка Видео,
// подсказка Текстам, Потолок расходов Claude. ИИ — заглушки ctx.fetch, наружу ничего не уходит.
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { migrations } from "../src/db/migrations.ts";
import { migrate, openDb } from "../src/db/index.ts";
import { addDays, cappedModel, claudeCost, parseEventDay, remindAt, SCENARIO_CHECK, SHOOTING, showroomViolations } from "../src/domain/notes.ts";
import { EQUIPMENT_CHECK } from "../src/domain/showroom.ts";
import { buildPrompt } from "../src/domain/texts.ts";
import { handleUpdate } from "../src/services/bot.ts";
import { claudeSpent, recordClaude } from "../src/services/claude-usage.ts";
import { noteReminders, runNextScenarioJob } from "../src/services/notes.ts";
import { getSection } from "../src/services/settings.ts";
import { runNextTextJob } from "../src/services/texts.ts";
import { ADMIN_TG, Browser, installAdmin, linkIn, makeApp, makeCtx, startPayload, tokenFrom, type T } from "./helpers.ts";

type App = Awaited<ReturnType<typeof makeApp>>;
type Reply = { status: number; body: unknown };
const ERZHAN = { id: 7001, first_name: "Ержан" };
const MB = 1024 * 1024;

async function addOperator(t: T, app: App, admin: Browser) {
  const inv = await admin.post("/api/invitations", { role: "operator" });
  await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, `/start ${startPayload(inv.json.link)}`));
  const b = new Browser(app);
  const r = await b.post("/api/auth/create-login", { token: tokenFrom(linkIn(t.telegram.lastTo(ERZHAN.id)!.text)!), login: "erzhan", password: "пароль-оператора-1" });
  if (r.status !== 200) throw new Error(JSON.stringify(r.json));
  return b;
}

/** Ответ Claude Messages API со структурированным JSON. */
const claude = (json: unknown, usage = { input_tokens: 2000, output_tokens: 3000 }): Reply => ({
  status: 200,
  body: { id: "msg_1", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", stop_sequence: null, content: [{ type: "text", text: JSON.stringify(json) }], usage },
});
const scen = (n: number, tag = "") =>
  Array.from({ length: n }, (_, i) => ({
    title: `Сценарий ${tag}${i + 1}`,
    hook: "Рассрочка 0-0-24 на всё оборудование от Kaspi",
    shots: ["Зал с оборудованием", "Крупно ценник"],
    voiceover: "Рассрочка 0-0-24 на всё оборудование от Kaspi.",
    duration_sec: 25,
    platforms: ["tiktok", "instagram"],
  }));

const lastKeyboard = (t: T, chat: number) => t.telegram.outbox.filter((m) => m.chatId === chat && m.keyboard).at(-1)!;
const press = async (t: T, from: { id: number; first_name: string }, label: RegExp) => {
  const m = lastKeyboard(t, from.id);
  const b = m.keyboard!.flat().find((x) => label.test(x.text) && x.data);
  if (!b) throw new Error(`нет кнопки ${label} в «${m.text}»`);
  await handleUpdate(t.ctx, t.telegram.makeCallback(from, m.messageId, b.data!));
};
const bodyOf = (t: T, host: string) => t.fetchCalls.filter((c) => c.url.includes(host)).map((c) => (typeof c.init?.body === "string" ? JSON.parse(c.init.body) : null));

describe("правила Заметок", () => {
  // Часы тестов: 21.12.2026 14:00 по Астане (понедельник).
  const now = new Date("2026-12-21T09:00:00Z");
  it("дата события словами и цифрами — от сегодняшнего дня по Астане", () => {
    expect(parseEventDay("через неделю", now)).toBe("2026-12-28");
    expect(parseEventDay("завтра", now)).toBe("2026-12-22");
    expect(parseEventDay("30.12", now)).toBe("2026-12-30");
    expect(parseEventDay("05.01", now)).toBe("2027-01-05");
    expect(parseEventDay("2026-12-31", now)).toBe("2026-12-31");
    expect(parseEventDay("когда-нибудь", now)).toBeNull();
  });
  it("«Пора снимать» — за N дней в 10:00 по Астане", () => {
    expect(remindAt("2026-12-30", 5).toISOString()).toBe("2026-12-25T05:00:00.000Z");
    expect(addDays("2026-12-30", 5)).toBe("2027-01-04");
  });
  it("цена запроса и замена модели на Потолке", () => {
    expect(claudeCost("claude-fable-5-2", { input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBeCloseTo(48);
    expect(claudeCost("claude-sonnet-5-6", { input_tokens: 1_000_000, output_tokens: 0 })).toBeCloseTo(2);
    expect(cappedModel("claude-fable-5-2", 29.99, 30)).toBe("claude-fable-5-2");
    expect(cappedModel("claude-fable-5-2", 30, 30)).toBe("claude-sonnet-5-6");
    expect(cappedModel("claude-haiku-5-5", 30, 30)).toBe("claude-haiku-5-5"); // дешевле Sonnet — остаётся
  });
  it("подсказка Текстам: условия из Заметки дословно", () => {
    const p = buildPrompt({ platforms: [], transcript: "", comment: "", note: { text: "Рассрочка 0-0-24 от Kaspi", day: "2026-12-28" } });
    expect(p).toContain("Заметка к этому Видео (событие 28.12.2026)");
    expect(p).toContain("«Рассрочка 0-0-24 от Kaspi»");
    expect(p).toMatch(/дословно/);
  });
});

describe("Заметки", () => {
  let t: T;
  let app: App;
  let admin: Browser;
  let erzhan: Browser;
  let reply: (url: string) => Reply;
  const anthropic = (r: () => Reply) => {
    reply = (url) =>
      url.endsWith("/audio/transcriptions")
        ? { status: 200, body: { text: "Через неделю рассрочка ноль ноль двадцать четыре на всё оборудование от Каспи", languages: [{ code: "ru" }] } }
        : url.includes("api.anthropic.com")
          ? r()
          : { status: 200, body: {} };
  };
  const runScenarios = async () => {
    while (await runNextScenarioJob(t.ctx)) {
      /* очередь */
    }
  };

  beforeEach(async () => {
    reply = () => ({ status: 200, body: {} });
    t = makeCtx({ env: { TELEGRAM_BOT_TOKEN: "123:abc", OPENAI_API_KEY: "sk-test", ANTHROPIC_API_KEY: "sk-ant-test" }, fetchReply: (url) => reply(url) });
    app = await makeApp(t);
    admin = await installAdmin(t, app);
    erzhan = await addOperator(t, app, admin);
  });

  it("1–2. Голосовое боту → карточка → «Сохранить» → Заметка с датой; 3 Сценария от Fable с точными условиями; «Ещё» — ещё 3", async () => {
    anthropic(() => claude({ event_date: "2026-12-28", text: "Рассрочка 0-0-24 на всё оборудование от Kaspi", language: "ru" }, { input_tokens: 500, output_tokens: 100 }));
    const voice = path.join(t.dir, "voice.oga");
    fs.writeFileSync(voice, "OggS fake voice");
    await handleUpdate(t.ctx, t.telegram.makeVoiceUpdate(ERZHAN, { id: "v1", path: voice }));
    expect(fs.existsSync(voice)).toBe(false); // голос удалён сразу после расшифровки

    const card = lastKeyboard(t, ERZHAN.id);
    expect(card.text).toContain("Рассрочка 0-0-24 на всё оборудование от Kaspi");
    expect(card.text).toMatch(/28\.12.*пн/);
    // Расшифровка — gpt-transcribe с подсказкой ru и kk, разбор — Sonnet 5.6
    const tr = t.fetchCalls.find((c) => c.url.endsWith("/audio/transcriptions"))!;
    const form = tr.init!.body as FormData;
    expect(form.getAll("languages[]")).toEqual(["ru", "kk"]);
    expect((form.get("file") as File).name).toBe("voice.ogg");
    expect(bodyOf(t, "anthropic")[0]).toMatchObject({ model: "claude-sonnet-5-6" });

    anthropic(() => claude({ scenarios: scen(3) }));
    await press(t, ERZHAN, /Сохранить/);
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Заметка сохранена/);
    let list = (await erzhan.get("/api/notes")).json;
    expect(list.items).toMatchObject([{ text: "Рассрочка 0-0-24 на всё оборудование от Kaspi", day: "2026-12-28", author: "Ержан · Оператор", writing: true, voice: true }]);
    const id = list.items[0].id;

    await runScenarios();
    const req = bodyOf(t, "anthropic").at(-1)!;
    expect(req.model).toBe("claude-fable-5-2");
    expect(req.output_config.effort).toBe("high");
    expect(req.thinking).toBeUndefined(); // у Fable размышление всегда включено, ручной бюджет не передаём
    expect(req.messages[0].content).toContain("Рассрочка 0-0-24 на всё оборудование от Kaspi");
    let n = (await erzhan.get(`/api/notes/${id}`)).json;
    expect(n.scenarioList).toHaveLength(3);
    expect(n.scenarioList[0]).toMatchObject({ hook: "Рассрочка 0-0-24 на всё оборудование от Kaspi", status: "new", model: "claude-fable-5-2", platformNames: ["Instagram", "TikTok"] });
    expect(n.scenarioList[0].copy).toContain("Что снимать");
    // Автору в бот — ссылка на Сценарии
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toContain(`https://content.test/ideas/notes/${id}`);

    // «Не подходит» учитывается в следующий раз; «Ещё сценарии» — плюс 3
    expect((await erzhan.post(`/api/scenarios/${n.scenarioList[0].id}/status`, { status: "rejected" })).status).toBe(200);
    anthropic(() => claude({ scenarios: scen(3, "б") }));
    await erzhan.post(`/api/notes/${id}/scenarios/more`);
    expect((await erzhan.post(`/api/notes/${id}/scenarios/more`)).status).toBe(400); // уже пишутся
    await runScenarios();
    const again = bodyOf(t, "anthropic").at(-1)!.messages[0].content as string;
    expect(again).toMatch(/Не подходит[\s\S]*Сценарий 1/);
    n = (await erzhan.get(`/api/notes/${id}`)).json;
    expect(n.scenarioList).toHaveLength(6);

    // Правка текста → предложение переписать; «Переписать» меняет только «Новые»
    await erzhan.post(`/api/scenarios/${n.scenarioList[1].id}/status`, { status: "work" });
    n = (await erzhan.post(`/api/notes/${id}`, { text: "Рассрочка 0-0-12 на всё оборудование от Kaspi" })).json;
    expect(n.stale).toBe(true);
    anthropic(() => claude({ scenarios: scen(3, "в") }));
    await erzhan.post(`/api/notes/${id}/scenarios/rewrite`);
    await runScenarios();
    n = (await erzhan.get(`/api/notes/${id}`)).json;
    expect(n.stale).toBe(false);
    expect(n.scenarioList.map((s: { status: string }) => s.status)).toEqual(["rejected", "work", "new", "new", "new"]);

    // Расходы Claude учтены по каждому запросу
    expect((t.db.prepare("SELECT COUNT(*) AS c FROM ai_usage").get() as { c: number }).c).toBe(4);
    list = (await erzhan.get("/api/notes")).json;
    expect(list.items[0].scenarios).toBe(4);
  });

  it("в кадре только то, что есть в шоуруме: подъёмник в Сценарии → повторный запрос с причиной", async () => {
    const lift = scen(3);
    lift[0].hook = "Сотрудник у подъёмника отвечает в камеру: «Чтобы подъёмники не простаивали!»";
    lift[2].shots = ["Машина на стенде сход-развала", "Крупно экран"];
    const answers = [claude({ scenarios: lift }), claude({ scenarios: scen(3, "ок") })];
    anthropic(() => answers.shift() ?? claude({ scenarios: scen(3, "лишний") }));
    const r = await admin.post("/api/notes", { text: "Рассрочка 0-0-24 на всё оборудование от Kaspi", day: "2026-12-28" });
    expect(r.status).toBe(200);
    const before = bodyOf(t, "anthropic").length;
    await runScenarios();
    const calls = bodyOf(t, "anthropic").slice(before);
    expect(calls).toHaveLength(2);
    const first = calls[0].messages[0].content as string;
    expect(first).toMatch(/Перед ответом проверь[\s\S]*НЕТ подъёмника/); // правило — последним в запросе
    const retry = calls[1].messages[0].content as string;
    expect(retry).toContain("Сценарий 1 «Сценарий 1»: в кадре подъёмник");
    expect(retry).toContain("Сценарий 3 «Сценарий 3»: в кадре машина внутри");
    const n = (await admin.get(`/api/notes/${r.json.id}`)).json;
    expect(n.scenarioList.map((s: { title: string }) => s.title)).toEqual(["Сценарий ок1", "Сценарий ок2", "Сценарий ок3"]);
  });

  it("Заметка о подъёмнике: слово «подъёмник» в кадре допустимо (каталог, коробка); машина внутри — нет", () => {
    const sc = scen(3).map((x) => ({ ...x, durationSec: 25, platforms: [] as never[] }));
    sc[0].shots = ["Менеджер листает каталог подъёмников"];
    expect(showroomViolations(sc, "Акция на подъёмники Nordberg")).toEqual([]);
    expect(showroomViolations(sc, "Рассрочка 0-0-24")).toHaveLength(1);
    sc[1].hook = "Машина заезжает в шоурум";
    expect(showroomViolations(sc, "Акция на подъёмники Nordberg")).toEqual(["Сценарий 2 «Сценарий 2»: в кадре машина внутри — в шоуруме этого нет."]);
  });

  describe("оборудование включать можно, работу на нём показывать нельзя (пользователь, 29.12.2026)", () => {
    const check = (shot: string) => showroomViolations([{ ...scen(1)[0], durationSec: 25, platforms: [] as never[], hook: "Угадай", shots: [shot] }], "", 1);
    const groups: Record<string, { bad: string[]; ok: string[] }> = {
      "стенд для форсунок": {
        bad: [
          "Включённый стенд Launch: форсунки распыляют жидкость в колбы", "Крупно факел распыла, уровень жидкости в каждой", "Менеджер запускает стенд для форсунок",
          "Стенд для чистки форсунок работает", "Колбы наполняются", "Жидкость в колбах стенда", "Стенд промывает форсунки", "Включённый стенд, форсунки льют в колбы",
        ],
        ok: [
          "Выключенный стенд для форсунок на синем столе", "Менеджер включает стенд для форсунок, загорается панель", "Включённый стенд Launch, крупно панель, пустые колбы",
          "Менеджер держит форсунку у стенда", "Стенд для форсунок без распыла и без жидкости в колбах",
        ],
      },
      "сканер и сход-развал": {
        bad: [],
        ok: ["Менеджер включает сканер и листает меню", "Сканер работает, крупно экран", "Включённый стенд сход-развала, крупно монитор и мишени", "Программатор ЭБУ на витрине, рука берёт кабель"],
      },
      "шиномонтаж и балансировка": {
        bad: ["Менеджер разбортовывает колесо на станке", "Станок Sivik балансирует колесо", "Колесо на станке крутится", "Крупно балансировка колеса", "Снимает шину с диска"],
        ok: ["Шиномонтажный станок Sivik КС-300 крупно", "Включённый балансировочный станок, горит панель", "Станок для балансировки колёс у стены", "Менеджер балансирует на одной ноге с коробкой"],
      },
      "проточка дисков": {
        bad: ["Станок Aomai протачивает диск", "Летит стружка", "Крупно: резец снимает слой металла с диска", "Менеджер показывает работу станка"],
        ok: ["Станок для проточки дисков Aomai, крупно резец", "Менеджер кладёт руку на станок Aomai"],
      },
      "споттер": {
        bad: ["Менеджер варит споттером шайбу", "Споттер Nordberg, летят искры от металла"],
        ok: ["Споттер Nordberg включён, крупно дисплей", "Менеджер варит кофе, рядом споттер"],
      },
      "масло и антифриз": {
        bad: ["Установка сливает старое масло", "Антифриз течёт по шлангу", "Старое масло стекает в колбу установки", "Установка прогоняет жидкость по контуру", "Менеджер меняет масло в АКПП", "Процесс замены антифриза", "Менеджер запускает установку"],
        ok: ["Установка для замены масла в АКПП, крупно панель", "Менеджер включает установку Техстенд, загорается экран", "Менеджер запускает меню установки", "Шланги и переходники из комплекта на столе"],
      },
      "кондиционеры": {
        bad: ["Установка TEXA заправляет кондиционер", "Установка откачивает фреон"],
        ok: ["Установка для заправки кондиционеров TEXA 705R, горит экран", "Менеджер листает меню установки Expert Way"],
      },
      "дымогенератор": {
        bad: ["Из шланга идёт дым", "Менеджер пускает дым из дымогенератора", "Клубы дыма над столом", "Дым показывает утечку", "Дымогенератор работает"],
        ok: ["Дымогенератор на синем столе, менеджер включает питание", "Рука берёт шланг дымогенератора, без дыма"],
      },
      "компрессор и пневмоинструмент": {
        bad: ["Компрессор работает", "Менеджер накачивает шину пистолетом", "Менеджер откручивает гайки пневмогайковёртом", "Гайковёрт в действии"],
        ok: ["Компрессор у стены, крупно манометр", "Менеджер берёт гайковёрт со стены", "Пистолет для подкачки шин в руке"],
      },
      "просто слова": {
        bad: [],
        ok: [
          "Рабочий стол менеджера", "Менеджер работает за компьютером", "Менеджер работает у станка с клиентом", "У станка менеджер работает с документами",
          "Надпись на экране: «Станок балансирует колесо за 2 минуты»", "Менеджер рассказывает, как станок балансирует колесо", "Станок не работает, менеджер разводит руками",
          "Менеджер объясняет, что установка умеет сливать масло", "Клиент качает головой", "Кто меняет масло на глаз?",
        ],
      },
    };
    for (const [name, g] of Object.entries(groups))
      it(name, () => {
        for (const s of g.bad) expect(check(s), s).toEqual([expect.stringContaining("работу не показывай")]);
        for (const s of g.ok) expect(check(s), s).toEqual([]);
      });

    it("Сценарии 1 и 3 выпуска 3 проходят (кадры по пересказу: дословного текста выпуска в проекте нет)", () => {
      for (const s of [
        "Клиент у витрины берёт сканер Launch: «Это же просто планшет»", "Менеджер включает сканер, загорается экран", "Палец листает меню диагностики на сканере Launch",
        "Менеджер показывает на экране, что умеет сканер", "Клиент выбирает сканер по картинке на коробке, менеджер качает головой", "Менеджер кладёт рядом два сканера и включает оба",
      ]) expect(check(s), s).toEqual([]);
    });

    it("о работе можно говорить за кадром; правило есть в запросе, причина в запрос не попадает", () => {
      const sc = { ...scen(1)[0], durationSec: 25, platforms: [] as never[], voiceover: "Станок балансирует колесо за две минуты." };
      expect(showroomViolations([sc], "", 1)).toEqual([]);
      expect(SHOOTING).toMatch(/Включать его можно/);
      expect(SCENARIO_CHECK).toContain(EQUIPMENT_CHECK);
      expect(SHOOTING + SCENARIO_CHECK).not.toMatch(/б\/у|(?<![а-яё])БУ(?![а-яё])/i);
    });
  });

  it("текст боту → Заметка; «Изменить дату» ждёт дату словами; «Отмена» — ничего не сохраняет", async () => {
    anthropic(() => claude({ event_date: "", text: "Семинар по чип-тюнингу в Алматы", language: "ru" }));
    await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, "Семинар по чип-тюнингу в Алматы, запиши"));
    let card = lastKeyboard(t, ERZHAN.id);
    expect(card.text).toMatch(/Дату события не понял/);
    expect(card.keyboard!.flat().map((b) => b.text)).not.toContain("✅ Сохранить");
    await press(t, ERZHAN, /Изменить дату/);
    await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, "непонятно"));
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Не понял дату/);
    await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, "15.01"));
    card = lastKeyboard(t, ERZHAN.id);
    expect(card.text).toMatch(/15\.01\.2027/);
    await press(t, ERZHAN, /Отмена/);
    expect((await erzhan.get("/api/notes")).json.items).toHaveLength(0);
    // Короткое «привет» — не Заметка
    const before = t.fetchCalls.length;
    await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, "привет"));
    expect(t.fetchCalls.length).toBe(before);
  });

  it("🎤 из панели: запись → расшифровка → разбор; плохая запись — понятная ошибка", async () => {
    anthropic(() => claude({ event_date: "2026-12-28", text: "Рассрочка 0-0-24 на всё оборудование от Kaspi", language: "ru" }));
    const audio = Buffer.alloc(4000, 7).toString("base64");
    const r = await erzhan.post("/api/notes/voice", { audio, mime: "audio/webm;codecs=opus" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ day: "2026-12-28", text: "Рассрочка 0-0-24 на всё оборудование от Kaspi", heard: expect.stringMatching(/ноль ноль/) });
    const tr = t.fetchCalls.find((c) => c.url.endsWith("/audio/transcriptions"))!;
    expect(((tr.init!.body as FormData).get("file") as File).name).toBe("voice.webm");
    expect((await erzhan.post("/api/notes/voice", { audio: "AAAA", mime: "audio/webm" })).json.message).toMatch(/пустая/);
    expect((await erzhan.post("/api/notes/voice", { audio, mime: "video/x-msvideo" })).json.message).toMatch(/незнакомом/);
    const s = await erzhan.post("/api/notes", { text: r.json.text, day: r.json.day, language: "ru", voice: true });
    expect(s.status).toBe(200);
  });

  it("4. Оператор видит все Заметки, правит только свои; Админ — любые", async () => {
    const mine = (await erzhan.post("/api/notes", { text: "Акция на сканеры Launch", day: "2026-12-30" })).json.id;
    const adminNote = (await admin.post("/api/notes", { text: "Выставка AutoExpo в Астане", day: "2027-01-10" })).json.id;
    const list = (await erzhan.get("/api/notes")).json;
    expect(list.items.map((i: { id: number }) => i.id)).toEqual([mine, adminNote]);
    expect((await erzhan.get(`/api/notes/${adminNote}`)).json.can.edit).toBe(false);
    expect((await erzhan.post(`/api/notes/${adminNote}`, { text: "чужая" })).status).toBe(403);
    expect((await erzhan.post(`/api/notes/${adminNote}/delete`, {})).status).toBe(403);
    expect((await erzhan.post(`/api/notes/${mine}`, { remindDays: 3 })).json.remindDays).toBe(3);
    expect((await admin.post(`/api/notes/${mine}`, { text: "Акция на сканеры Launch до конца года" })).status).toBe(200);
    expect((await erzhan.post("/api/notes", { text: "Прошлое", day: "2026-12-01" })).status).toBe(400);
    // Остальные вкладки «Идей» и Настройки Оператору закрыты
    expect((await erzhan.get("/api/settings")).status).toBe(403);
  });

  it("3. «Пора снимать» за 5 дней в 10:00 — автору и Админам; в день события без Видео — второе", async () => {
    anthropic(() => claude({ scenarios: scen(3) }));
    const id = (await erzhan.post("/api/notes", { text: "Рассрочка 0-0-24 от Kaspi", day: "2026-12-30" })).json.id;
    await runScenarios();
    expect(await noteReminders(t.ctx)).toEqual([]);
    t.advance(new Date("2026-12-25T04:59:00Z").getTime() - t.ctx.now().getTime());
    expect(await noteReminders(t.ctx)).toEqual([]);
    t.advance(60_000); // 25.12 10:00 Астаны
    expect(await noteReminders(t.ctx)).toEqual([`«Пора снимать» — Заметка №${id}`]);
    for (const chat of [ERZHAN.id, ADMIN_TG]) {
      const m = t.telegram.lastTo(chat)!.text;
      expect(m).toMatch(/Пора снимать: Рассрочка 0-0-24 от Kaspi/);
      expect(m).toContain(`https://content.test/ideas/notes/${id}`);
    }
    expect(await noteReminders(t.ctx)).toEqual([]); // не повторяется
    const feed = (await erzhan.get("/api/notifications")).json.items;
    expect(feed[0]).toMatchObject({ kind: "note_soon" });

    t.advance(new Date("2026-12-30T04:00:00Z").getTime() - t.ctx.now().getTime()); // 30.12 09:00
    expect(await noteReminders(t.ctx)).toEqual([`в день события — Заметка №${id}`]);
    expect(t.telegram.lastTo(ADMIN_TG)!.text).toMatch(/Сегодня: Рассрочка[\s\S]*Видео к этой Заметке ещё нет/);
    expect(await noteReminders(t.ctx)).toEqual([]);
  });

  it("событие ближе N дней — напоминание сразу, но вместе со Сценариями; Telegram можно выключить", async () => {
    // Админ выключил «Скоро событие из Заметки» в Telegram — в ленте есть, в Telegram нет
    expect((await admin.post("/api/me/notify", { prefs: { note_soon: false } })).status).toBe(200);
    anthropic(() => claude({ scenarios: scen(3) }));
    const id = (await erzhan.post("/api/notes", { text: "День открытых дверей", day: "2026-12-23" })).json.id;
    expect(await noteReminders(t.ctx)).toEqual([]); // ждём Сценарии
    await runScenarios();
    const adminBefore = t.telegram.outbox.filter((m) => m.chatId === ADMIN_TG).length;
    expect(await noteReminders(t.ctx)).toEqual([`«Пора снимать» — Заметка №${id}`]);
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Сценариев: 3/);
    expect(t.telegram.outbox.filter((m) => m.chatId === ADMIN_TG).length).toBe(adminBefore);
    expect((await admin.get("/api/notifications")).json.items[0]).toMatchObject({ kind: "note_soon" });
  });

  it("5. Видео в боте: шаг «К Заметке?» → привязка; Тексты получают условия из Заметки; отвязать в карточке", async () => {
    const id = (await admin.post("/api/notes", { text: "Рассрочка 0-0-24 на всё оборудование от Kaspi", day: "2026-12-28" })).json.id;
    await admin.post("/api/notes", { text: "Далёкое событие", day: "2027-02-20" }); // дальше 14 дней — не в списке
    const f = path.join(t.dir, "botapi-v.mp4");
    fs.writeFileSync(f, "fake video bytes");
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(ERZHAN, { id: "fv1", name: "IMG_1.MOV", size: 50 * MB, path: f }, "Показываем рассрочку"));
    const step = lastKeyboard(t, ERZHAN.id);
    expect(step.text).toMatch(/К Заметке\?/);
    const labels = step.keyboard!.flat().map((b) => b.text);
    expect(labels).toEqual(["28.12 · Рассрочка 0-0-24 на всё оборудование от…", "Без Заметки"]);
    await press(t, ERZHAN, /^28\.12/);
    expect(lastKeyboard(t, ERZHAN.id).text).toMatch(/Шаг 1 из 2/);
    await press(t, ERZHAN, /Готово|Дальше/);
    await press(t, ERZHAN, /Сразу|Сейчас/);
    const vid = (t.db.prepare("SELECT id, note_id FROM videos").get() as { id: number; note_id: number });
    expect(vid.note_id).toBe(id);

    // Тексты (OpenAI): в запросе — условия из Заметки
    t.db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('models', ?, '2026-01-01') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ texts: "gpt-6-luna" }));
    reply = () => ({ status: 200, body: {} });
    while (await runNextTextJob(t.ctx)) {
      /* очередь */
    }
    const req = t.fetchCalls.find((c) => c.url.endsWith("/v1/responses"));
    expect(req && String(req.init!.body)).toContain("Рассрочка 0-0-24 на всё оборудование от Kaspi");

    const card = (await erzhan.get(`/api/videos/${vid.id}`)).json.note;
    expect(card).toMatchObject({ linked: { id, text: "Рассрочка 0-0-24 на всё оборудование от Kaspi" }, canChange: true });
    expect((await erzhan.get(`/api/notes/${id}`)).json.videoList).toHaveLength(1);
    expect((await erzhan.post(`/api/videos/${vid.id}/note`, { noteId: 0 })).status).toBe(200);
    expect((await erzhan.get(`/api/videos/${vid.id}`)).json.note.linked).toBeNull();
  });

  it("6. Потолок расходов Claude: 80 % — Уведомление, 100 % — Sonnet 5.6 до конца месяца; счётчик в «Модели ИИ»", async () => {
    const s = (await admin.get("/api/settings")).json;
    expect(s.settings.models).toMatchObject({ scenarios: "claude-fable-5-2", claudeCapUsd: 30 });
    expect(s.claude).toMatchObject({ spentUsd: 0, capUsd: 30, capped: false, monthLabel: "декабре" });
    s.settings.models.claudeCapUsd = 1;
    expect((await admin.post("/api/settings", { settings: { models: s.settings.models } })).status).toBe(200);
    expect(getSection(t.ctx, "models").claudeCapUsd).toBe(1);

    // $0,80 — порог 80 %
    await recordClaude(t.ctx, { task: "scenarios", model: "claude-fable-5-2", wanted: "claude-fable-5-2", usage: { input_tokens: 0, output_tokens: 20_000 } });
    expect(claudeSpent(t.ctx)).toBeCloseTo(0.8);
    expect(t.telegram.lastTo(ADMIN_TG)!.text).toMatch(/Расходы Claude — 80 % Потолка/);
    await recordClaude(t.ctx, { task: "notes", model: "claude-sonnet-5-6", wanted: "claude-sonnet-5-6", usage: { input_tokens: 10, output_tokens: 10 } });
    expect(t.telegram.outbox.filter((m) => /80 % Потолка/.test(m.text))).toHaveLength(1); // один раз за месяц

    // Сценарий на $0,40 — переходим Потолок
    anthropic(() => claude({ scenarios: scen(3) }, { input_tokens: 0, output_tokens: 10_000 }));
    const id = (await admin.post("/api/notes", { text: "Акция", day: "2026-12-30" })).json.id;
    await runScenarios();
    expect(bodyOf(t, "anthropic").at(-1)!.model).toBe("claude-fable-5-2");
    expect(t.telegram.lastTo(ADMIN_TG)!.text).toMatch(/Потолок расходов Claude достигнут[\s\S]*claude-sonnet-5-6/);
    // Дальше — Sonnet 5.6, подпись Сценариев честная
    await admin.post(`/api/notes/${id}/scenarios/more`);
    await runScenarios();
    expect(bodyOf(t, "anthropic").at(-1)!.model).toBe("claude-sonnet-5-6");
    expect((await admin.get(`/api/notes/${id}`)).json.scenarioList.at(-1).model).toBe("claude-sonnet-5-6");
    const view = (await admin.get("/api/settings")).json.claude;
    expect(view).toMatchObject({ capped: true, capUsd: 1, fallback: "claude-sonnet-5-6" });
    expect(view.spentUsd).toBeGreaterThanOrEqual(1);

    // Новый месяц — снова Fable
    t.advance(new Date("2027-01-01T00:00:00Z").getTime() - t.ctx.now().getTime());
    await admin.post(`/api/notes/${id}/scenarios/more`);
    await runScenarios();
    expect(bodyOf(t, "anthropic").at(-1)!.model).toBe("claude-fable-5-2");
  });

  it("на работающем сервере обновление не меняет модель Текстов молча", () => {
    const db = openDb(":memory:");
    migrate(db, migrations.filter((m) => m.id < 11));
    db.prepare("INSERT INTO people (role, display_name) VALUES ('admin', 'Тимур')").run();
    migrate(db);
    const row = db.prepare("SELECT value FROM settings WHERE key = 'models'").get() as { value: string };
    expect(JSON.parse(row.value)).toEqual({ texts: "gpt-6-luna" });
    // Новая установка — сразу новые умолчания
    expect(t.db.prepare("SELECT value FROM settings WHERE key = 'models'").get()).toBeUndefined();
  });
});
