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
import type { Ctx } from "./context.ts";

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

/** Расшифровать mp3. gpt-transcribe получает подсказку языков ru и kk (казахский — kk по ISO 639-1). */
export async function transcribe(ctx: Ctx, audioFile: string, model: string): Promise<Transcript> {
  if (ctx.config.aiFake) return { text: "Показываем диагностику автомобиля сканером за пять минут.", langs: ["ru"] };
  const key = keyOf(ctx, "openai");
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(audioFile)], { type: "audio/mpeg" }), path.basename(audioFile));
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
  const prompt = buildPrompt(req);
  const schema = responseSchema(platforms);
  const json = providerOf(model) === "anthropic" ? await claudeJson(ctx, model, prompt, schema) : await openaiJson(ctx, model, prompt, schema);
  return parseAiResult(json, platforms);
}

/** OpenAI Responses API со строгой JSON-схемой (Structured Outputs). */
async function openaiJson(ctx: Ctx, model: string, prompt: string, schema: object): Promise<unknown> {
  const key = keyOf(ctx, "openai");
  const body = await openai(ctx, "https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model,
      input: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: prompt },
      ],
      text: { format: { type: "json_schema", name: "post_texts", schema, strict: true } },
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

/** Claude через официальный SDK: messages.parse со схемой в output_config.format. */
async function claudeJson(ctx: Ctx, model: string, prompt: string, schema: object): Promise<unknown> {
  const client = new Anthropic({ apiKey: keyOf(ctx, "anthropic"), baseURL: ANTHROPIC_URL, fetch: ctx.fetch, timeout: 180_000, maxRetries: 2 });
  try {
    const msg = await client.messages.parse({
      model,
      max_tokens: 16000,
      // Задача узкая и короткая: меньше рассуждений — быстрее и дешевле.
      output_config: { effort: "low", format: jsonSchemaOutputFormat(schema as any, { transform: false }) },
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: prompt }],
    });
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
