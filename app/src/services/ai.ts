// Запросы к ИИ (тикет 28): расшифровка — всегда OpenAI (Claude звук не принимает), тексты — OpenAI или Claude.
// Ключи берутся из .env через ctx.secrets; в тестах ctx.fetch — заглушка, наружу ничего не уходит.
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { jsonSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/json-schema";
import {
  PROVIDER_KEY,
  PROVIDER_NAME,
  SYSTEM_PROMPT,
  TextsError,
  buildPrompt,
  parseAiResult,
  providerOf,
  responseSchema,
  type AiResult,
  type Provider,
  type TextsRequest,
} from "../domain/texts.ts";
import {
  SCENARIO_SYSTEM,
  fakeParseNote,
  parseNotePrompt,
  parseNoteResult,
  parseNoteSchema,
  parseScenarios,
  scenarioPrompt,
  scenarioSchema,
  showroomViolations,
  type ParsedNote,
  type Scenario,
  type ScenarioRequest,
  type Usage,
} from "../domain/notes.ts";
import {
  DIGEST_REVIEW_SYSTEM, DIGEST_SCENARIOS, DIGEST_SYSTEM, digestPrompt, digestReviewPrompt, digestReviewSchema, digestScenarioSchema, parseDigestReviews,
  type DigestRequest, type DigestVideo,
} from "../domain/digest-ideas.ts";
import { TOPIC_MODEL, TOPIC_SYSTEM, parseTopicVerdicts, topicPrompt, topicSchema, type TopicVerdict, type TopicVideo } from "../domain/digest-topic.ts";
import { HIT_SYSTEM, cleanScenario, hitPrompt, type HitRequest } from "../domain/hits.ts";
import { REVIEW_SYSTEM, parseReview, reviewPrompt, reviewSchema, type Review, type ReviewRequest } from "../domain/report.ts";
import { modelUnderCap, recordClaude } from "./claude-usage.ts";
import type { Ctx } from "./context.ts";
import { getSection } from "./settings.ts";

/** Адрес API Claude задан явно: переменные окружения сервера его не меняют. */
const ANTHROPIC_URL = "https://api.anthropic.com";

/** Лимит файла расшифровки OpenAI. */
export const TRANSCRIBE_MAX_BYTES = 25 * 1024 * 1024;

function keyOf(ctx: Ctx, provider: Provider): string {
  const key = ctx.secrets.get(PROVIDER_KEY[provider]);
  if (!key) throw new TextsError(`Не задан ключ ${PROVIDER_NAME[provider]} — Настройки → Ключи`);
  return key;
}

const errText = (b: any, status: number) =>
  String(b?.error?.message ?? b?.error ?? `HTTP ${status}`).slice(0, 200);

/** Запрос к OpenAI с одним повтором при сбое сети, 429 и 5xx. */
async function openai(ctx: Ctx, url: string, init: RequestInit): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await ctx.fetch(url, { ...init, signal: AbortSignal.timeout(180_000) });
    } catch (e) {
      if (attempt < 2) continue;
      throw new TextsError(`Нет связи с OpenAI: ${(e as Error).message}`);
    }
    let body: any = null;
    try {
      body = await res.json();
    } catch {
      /* не JSON */
    }
    if (res.ok) return body;
    if ((res.status === 429 || res.status >= 500) && attempt < 2) continue;
    if (res.status === 401) throw new TextsError(`OpenAI не принял ключ: ${errText(body, res.status)}`);
    throw new TextsError(`OpenAI: ${errText(body, res.status)}`);
  }
}

// ---------- расшифровка

export type Transcript = { text: string; langs: string[] };

/**
 * Расшифровать звук (mp3 из Видео, ogg голосового в боте, webm/mp4 из браузера).
 * gpt-transcribe получает подсказку языков ru и kk (казахский — kk по ISO 639-1).
 */
export async function transcribe(ctx: Ctx, audioFile: string, model: string, as?: { name: string; mime: string }): Promise<Transcript> {
  if (ctx.config.aiFake) {
    return as
      ? { text: "Через неделю рассрочка ноль ноль двадцать четыре на всё оборудование от Каспи банка", langs: ["ru"] }
      : { text: "Показываем диагностику автомобиля сканером за пять минут.", langs: ["ru"] };
  }
  const key = keyOf(ctx, "openai");
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(audioFile)], { type: as?.mime ?? "audio/mpeg" }), as?.name ?? path.basename(audioFile));
  form.append("model", model);
  if (model === "gpt-transcribe") {
    form.append("languages[]", "ru");
    form.append("languages[]", "kk");
  }
  const body = await openai(ctx, "https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: form,
  });
  const langs = Array.isArray(body?.languages) ? body.languages.map((l: any) => String(l?.code ?? "")).filter(Boolean) : [];
  if (!langs.length && typeof body?.language === "string") langs.push(body.language);
  return { text: String(body?.text ?? "").trim(), langs };
}

// ---------- тексты

export async function writeTexts(ctx: Ctx, model: string, req: TextsRequest): Promise<AiResult> {
  const platforms = req.platforms.map((p) => p.platform);
  if (ctx.config.aiFake) return fakeTexts(req);
  const { json } = await aiJson(ctx, model, { task: "texts", system: SYSTEM_PROMPT, prompt: buildPrompt(req), schema: responseSchema(platforms), name: "post_texts", effort: "low" });
  return parseAiResult(json, platforms);
}

// ---------- Заметки и Сценарии (тикет 46)

/** Разобрать Заметку: дата события и суть. Модель — строка «Разбор Заметки». */
export async function parseNote(ctx: Ctx, raw: string): Promise<ParsedNote> {
  if (ctx.config.aiFake) return fakeParseNote(raw, ctx.now());
  const model = getSection(ctx, "models").notes;
  const { json } = await aiJson(ctx, model, {
    task: "notes",
    system: "Ты помогаешь вести календарь событий компании. Отвечай строго по схеме.",
    prompt: parseNotePrompt(raw, ctx.now()),
    schema: parseNoteSchema(),
    name: "note",
    effort: "low",
  });
  return parseNoteResult(json, raw, ctx.now());
}

/** 3 Сценария к Заметке. Модель — строка «Сценарии» (по умолчанию Fable 5.2, высокое усилие размышления). */
export async function writeScenarios(ctx: Ctx, req: ScenarioRequest): Promise<{ scenarios: Scenario[]; model: string }> {
  const wanted = getSection(ctx, "models").scenarios;
  if (ctx.config.aiFake) return { scenarios: fakeScenarios(req), model: wanted };
  return askScenarios(ctx, wanted, { system: SCENARIO_SYSTEM, prompt: (fix) => scenarioPrompt({ ...req, fix }), about: req.note.text, count: 3 });
}

/** Сценарии по нашему хиту (тикет 47): 5 по залетевшему Видео, 3 по лучшему за неделю. Модель — та же строка «Сценарии». */
export async function writeHitScenarios(ctx: Ctx, req: HitRequest): Promise<{ scenarios: Scenario[]; model: string }> {
  const wanted = getSection(ctx, "models").scenarios;
  if (ctx.config.aiFake) return { scenarios: fakeHitScenarios(req), model: wanted };
  const r = await askScenarios(ctx, wanted, { system: HIT_SYSTEM, prompt: (fix) => hitPrompt({ ...req, fix }), about: req.title, count: req.count, maxTokens: 24_000 });
  return { ...r, scenarios: r.scenarios.map(cleanScenario) };
}

/** Почему выстрелили чужие ролики (тикет 41): один запрос на весь выпуск. Модель — строка «Подборка идей». Номер ролика → причины. */
export async function reviewDigest(ctx: Ctx, videos: DigestVideo[], images: AiImage[]): Promise<{ reasons: Map<number, string[]>; model: string }> {
  const wanted = getSection(ctx, "models").ideas;
  if (ctx.config.aiFake) return { reasons: new Map(videos.map((_, i) => [i + 1, ["Узнаваемая ситуация с первой секунды.", "Короткий ролик досматривают до конца."]])), model: wanted };
  const { json, model } = await aiJson(ctx, wanted, {
    task: "ideas", system: DIGEST_REVIEW_SYSTEM, prompt: digestReviewPrompt(videos), schema: digestReviewSchema(), name: "digest_reviews", effort: "medium", timeoutMs: 600_000, images,
  });
  return { reasons: parseDigestReviews(json, videos.length), model };
}

/** О чём чужие ролики: оборудование, автосервис или мимо (тикет 41, доработка). Номер ролика → решение. */
export async function checkTopics(ctx: Ctx, videos: TopicVideo[], images: AiImage[] = []): Promise<Map<number, TopicVerdict>> {
  if (ctx.config.aiFake) return new Map(videos.map((_, i) => [i + 1, { about: "service", why: "Про автосервис." }]));
  const { json } = await aiJson(ctx, TOPIC_MODEL, {
    task: "ideas_topic", system: TOPIC_SYSTEM, prompt: topicPrompt(videos), schema: topicSchema(), name: "topic_verdicts", effort: "medium", timeoutMs: 120_000, images,
  });
  return parseTopicVerdicts(json, videos.length);
}

/** 3 Сценария по роликам выпуска (тикет 41). Модель — строка «Сценарии». */
export async function writeDigestScenarios(ctx: Ctx, req: DigestRequest): Promise<{ scenarios: Scenario[]; model: string }> {
  const wanted = getSection(ctx, "models").scenarios;
  if (ctx.config.aiFake) return { scenarios: fakeDigestScenarios(req), model: wanted };
  const r = await askScenarios(ctx, wanted, {
    system: DIGEST_SYSTEM, prompt: (fix) => digestPrompt({ ...req, fix }), about: "", count: DIGEST_SCENARIOS, maxTokens: 24_000, schema: digestScenarioSchema(),
  });
  return { ...r, scenarios: r.scenarios.map(cleanScenario) };
}

type ScenarioAsk = { schema?: object; system: string; prompt: (fix: string[]) => string; about: string; count: number; maxTokens?: number };

async function askScenarios(ctx: Ctx, wanted: string, o: ScenarioAsk): Promise<{ scenarios: Scenario[]; model: string }> {
  // До 2 повторов, если в кадре то, чего нет в шоуруме; после — отдаём лучший из ответов.
  let best: { scenarios: Scenario[]; model: string; bad: number } | null = null;
  let fix: string[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const { json, model } = await aiJson(ctx, wanted, {
      task: "scenarios",
      system: o.system,
      prompt: o.prompt(fix),
      schema: o.schema ?? scenarioSchema(),
      name: "scenarios",
      effort: "high",
      timeoutMs: 600_000,
      maxTokens: o.maxTokens,
    });
    const scenarios = parseScenarios(json, o.count);
    fix = showroomViolations(scenarios, o.about, o.count);
    if (!best || fix.length < best.bad) best = { scenarios, model, bad: fix.length };
    if (fix.length === 0) break;
  }
  return { scenarios: best!.scenarios, model: best!.model };
}

/** Разбор Публикации для Отчёта: 2–3 причины и совет (тикет 37). Модель — строка «Отчёт аналитики». */
export async function reviewPost(ctx: Ctx, req: ReviewRequest): Promise<{ review: Review; model: string }> {
  const wanted = getSection(ctx, "models").report;
  if (ctx.config.aiFake) return { review: { reasons: ["Понятная тема с первых секунд.", "Короткое видео досматривают."], advice: "Повтори ту же тему с другим прибором." }, model: wanted };
  const { json, model } = await aiJson(ctx, wanted, { task: "report", system: REVIEW_SYSTEM, prompt: reviewPrompt(req), schema: reviewSchema(), name: "post_review", effort: "low" });
  return { review: parseReview(json), model };
}

/** Картинка к запросу: подпись к ней, вид и base64. */
export type AiImage = { label: string; mime: "image/jpeg" | "image/png" | "image/webp" | "image/gif"; data: string };

type AiCall = { images?: AiImage[]; task: string; system: string; prompt: string; schema: object; name: string; effort: "low" | "medium" | "high"; timeoutMs?: number; maxTokens?: number };

/** Запрос к выбранной модели; у Claude — с учётом Потолка (model — какая модель ответила на самом деле). */
async function aiJson(ctx: Ctx, wanted: string, c: AiCall): Promise<{ json: unknown; model: string }> {
  if (providerOf(wanted) !== "anthropic") return { json: await openaiJson(ctx, wanted, c.prompt, c.schema, c.system, c.name, c.images), model: wanted };
  const model = modelUnderCap(ctx, wanted);
  return { json: await claudeJson(ctx, model, wanted, c), model };
}

/** OpenAI Responses API со строгой JSON-схемой (Structured Outputs). */
async function openaiJson(ctx: Ctx, model: string, prompt: string, schema: object, system = SYSTEM_PROMPT, name = "post_texts", images: AiImage[] = []): Promise<unknown> {
  const key = keyOf(ctx, "openai");
  const body = await openai(ctx, "https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model,
      input: [
        { role: "system", content: system },
        {
          role: "user",
          content: images.length
            ? [...images.flatMap((i) => [{ type: "input_text", text: i.label }, { type: "input_image", image_url: `data:${i.mime};base64,${i.data}`, detail: "low" }]), { type: "input_text", text: prompt }]
            : prompt,
        },
      ],
      text: { format: { type: "json_schema", name, schema, strict: true } },
    }),
  });
  if (body?.status === "incomplete") throw new TextsError(`OpenAI оборвал ответ: ${body?.incomplete_details?.reason ?? "неизвестно"}`);
  for (const item of Array.isArray(body?.output) ? body.output : []) {
    if (item?.type !== "message") continue;
    for (const c of item.content ?? []) {
      if (c?.type === "refusal") throw new TextsError(`OpenAI отказался писать текст: ${String(c.refusal ?? "").slice(0, 200)}`);
      if (c?.type === "output_text") {
        try {
          return JSON.parse(c.text);
        } catch {
          throw new TextsError("OpenAI вернул не JSON");
        }
      }
    }
  }
  throw new TextsError("OpenAI не вернул текст");
}

/**
 * Claude через официальный SDK: messages.parse со схемой в output_config.format. Размышление у моделей 5.x адаптивное
 * (у Fable 5.2 всегда включено, ручной budget_tokens не принимается) — глубину задаёт effort.
 * Каждый ответ записывается в учёт расходов (Потолок, тикет 46).
 */
async function claudeJson(ctx: Ctx, model: string, wanted: string, c: AiCall): Promise<unknown> {
  const client = new Anthropic({ apiKey: keyOf(ctx, "anthropic"), baseURL: ANTHROPIC_URL, fetch: ctx.fetch, timeout: c.timeoutMs ?? 180_000, maxRetries: 2 });
  try {
    const msg = await client.messages.parse({
      model,
      max_tokens: c.maxTokens ?? 16_000,
      output_config: { effort: c.effort, format: jsonSchemaOutputFormat(c.schema as any, { transform: false }) },
      system: c.system,
      messages: [{ role: "user", content: c.images?.length ? withImages(c.images, c.prompt) : c.prompt }],
    });
    if (msg.usage) await recordClaude(ctx, { task: c.task, model, wanted, usage: msg.usage as Usage });
    if (msg.stop_reason === "refusal") throw new TextsError("Claude отказался писать текст");
    if (msg.stop_reason === "max_tokens") throw new TextsError("Claude не уложился в длину ответа");
    if (msg.parsed_output == null) throw new TextsError("Claude не вернул текст");
    return msg.parsed_output;
  } catch (e) {
    if (e instanceof TextsError) throw e;
    if (e instanceof Anthropic.AuthenticationError) throw new TextsError(`Claude не принял ключ: ${e.message.slice(0, 200)}`);
    if (e instanceof Anthropic.APIConnectionError) throw new TextsError(`Нет связи с Claude: ${e.message.slice(0, 200)}`);
    if (e instanceof Anthropic.APIError) throw new TextsError(`Claude: ${e.message.slice(0, 200)}`);
    throw new TextsError(`Claude: ${(e as Error).message.slice(0, 200)}`);
  }
}

const withImages = (images: AiImage[], prompt: string): Anthropic.ContentBlockParam[] => [
  ...images.flatMap((i): Anthropic.ContentBlockParam[] => [
    { type: "text", text: i.label },
    { type: "image", source: { type: "base64", media_type: i.mime, data: i.data } },
  ]),
  { type: "text", text: prompt },
];

/** Пробный запрос для экрана «Ключи»: список моделей (бесплатно). */
export async function probeAnthropic(ctx: Ctx): Promise<{ ok: boolean; message: string }> {
  const key = ctx.secrets.get("ANTHROPIC_API_KEY");
  if (!key) return { ok: false, message: "не задан" };
  const client = new Anthropic({ apiKey: key, baseURL: ANTHROPIC_URL, fetch: ctx.fetch, timeout: 15_000, maxRetries: 0 });
  try {
    await client.models.list({ limit: 1 });
    return { ok: true, message: "работает" };
  } catch (e) {
    return { ok: false, message: `ошибка: ${(e as Error).message.slice(0, 160)}` };
  }
}

/** Заглушка ИИ (AI_FAKE=1): короткие тексты по шаблону, чтобы проверить экраны без ключей. */
function fakeTexts(req: TextsRequest): AiResult {
  const posts: AiResult["posts"] = {};
  for (const p of req.platforms) {
    const ru = req.previous?.[p.platform] ? "Другой вариант: диагностика за 5 минут — смотрите до конца." : "Диагностика авто за 5 минут сканером — показываем все блоки.";
    const kz = "Көлікті 5 минутта сканермен тексереміз.";
    const body = p.language === "kz" ? kz : p.language === "both" ? `${ru}\n\n${kz}` : ru;
    posts[p.platform] = {
      title: p.platform === "youtube" ? "Диагностика авто за 5 минут" : "",
      body,
      hashtags: p.platform === "telegram" ? [] : ["#диагностика", "#автосервис"],
    };
  }
  return { name: "Диагностика сканером за 5 минут", posts };
}

/** Заглушка Сценариев (AI_FAKE=1): 3 Сценария из текста Заметки — проверить экраны без ключей. */
function fakeScenarios(req: ScenarioRequest): Scenario[] {
  const fact = req.note.text.split(/[.!\n]/)[0]!.trim();
  const n = req.existing.length;
  return [1, 2, 3].map((i) => ({
    title: `${["Цифры на экране", "Диалог с клиентом", "Быстрый обход зала"][i - 1]} · вариант ${n + i}`,
    hook: `«${fact}» — крупно в первом кадре.`,
    shots: ["Общий план магазина", "Крупно прибор и ценник", "Финальная плашка с условиями"],
    voiceover: fact,
    durationSec: 20 + i * 10,
    platforms: ["tiktok", "instagram", "youtube"],
  }));
}

/** Заглушка Сценариев по нашему хиту (AI_FAKE=1). */
function fakeHitScenarios(req: HitRequest): Scenario[] {
  const n = req.existing.length;
  return Array.from({ length: req.count }, (_, i) => ({
    title: `${["Тот же вопрос, другой прибор", "Механик 1990 и механик 2026", "Проверь себя за 5 секунд", "Клиент говорит: само пройдёт", "Один экран, одна ошибка"][i % 5]} · вариант ${n + i + 1}`,
    hook: "Крупно экран прибора и вопрос: «Угадаешь, что сломалось?»",
    shots: ["Сотрудник держит сканер у витрины", "Крупно экран с кодом ошибки", "Сотрудник отвечает на вопрос в камеру"],
    voiceover: "Ответ за пять секунд. Проверь себя.",
    durationSec: 20 + i * 5,
    platforms: ["tiktok", "instagram", "youtube"],
  }));
}

/** Заглушка Сценариев Подборки (AI_FAKE=1). */
function fakeDigestScenarios(req: DigestRequest): Scenario[] {
  const n = req.existing.length;
  return ["Фейс-контроль для сканеров", "Если бы сканер умел говорить", "Клиент: я сразу знал, что сломалось"].map((title, i) => ({
    title: `${title} · вариант ${n + i + 1}`,
    hook: "Крупно экран сканера и надпись: «Угадай ошибку»",
    shots: ["Сотрудник у витрины со сканерами", "Крупно экран прибора", "Сотрудник отвечает в камеру"],
    voiceover: "Сканер всё помнит. Даже то, о чём клиент молчит.",
    durationSec: 25 + i * 5,
    platforms: ["tiktok", "instagram"],
    basedOn: [(i % req.videos.length) + 1],
  }));
}
