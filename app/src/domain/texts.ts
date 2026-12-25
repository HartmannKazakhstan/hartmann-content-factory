// Тексты публикации (тикет 28): язык, запрос к ИИ, разбор ответа, сборка поста с постоянными хештегами и подписью.
// Чистые функции — общие для работника, сервера и панели.
import { LANG_LABEL, PLATFORM_NAMES, normalizeHashtags, type Lang, type PlatformSettings } from "./settings.ts";
import { PLATFORMS, type Person, type Platform } from "./types.ts";
import { FINAL_VIDEO_STATUSES, type VideoStatus } from "./video.ts";

export type Provider = "openai" | "anthropic";

/** Модели Claude начинаются с «claude-», остальные — OpenAI. */
export const providerOf = (model: string): Provider => (model.startsWith("claude-") ? "anthropic" : "openai");
export const PROVIDER_KEY: Record<Provider, string> = { openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY" };
export const PROVIDER_NAME: Record<Provider, string> = { openai: "OpenAI", anthropic: "Claude (Anthropic)" };

/** Длина всего поста (текст + подпись + хештеги) по правилам Площадок; YouTube — описание. */
export const MAX_CHARS: Record<Platform, number> = {
  youtube: 5000,
  instagram: 2200,
  tiktok: 2200,
  telegram: 1024, // подпись к видео в Telegram
  facebook: 5000,
  threads: 500,
};
export const MAX_TITLE = 100; // заголовок YouTube
/** Сколько хештегов ИИ добавляет сам (постоянные из Настроек — сверху). */
export const AI_HASHTAGS = 3;
/** Instagram принимает не больше 30 хештегов. */
const MAX_TAGS: Partial<Record<Platform, number>> = { instagram: 30 };

export const LANG_SHORT: Record<Lang, string> = { ru: "RU", kz: "KZ", both: "RU + KZ" };

/** Язык текстов Площадки: выбор для Видео сильнее настройки Площадки. */
export function langFor(platform: Platform, videoLang: string | null, settings: Record<Platform, PlatformSettings>): Lang {
  if (videoLang === "ru" || videoLang === "kz" || videoLang === "both") return videoLang;
  return settings[platform].language;
}

// ---------- запрос к ИИ

export type TextsRequest = {
  platforms: { platform: Platform; language: Lang; instruction: string; fixedHashtags: string[]; signature: string }[];
  transcript: string;
  comment: string;
  /** «Переписать ИИ»: прежние тексты — чтобы написать другой вариант. */
  previous?: Partial<Record<Platform, string>>;
  /** Заметка, к которой привязано Видео (тикет 46): точные условия события. */
  note?: { text: string; day: string };
};

const LANG_RULE: Record<Lang, string> = {
  ru: "на русском языке",
  kz: "на казахском языке (қазақ тілі, кириллица)",
  both: "на двух языках: сначала по-русски, затем тот же смысл по-казахски (қазақ тілі, кириллица) отдельным абзацем",
};

// Промпт написан без длинного тире: модель копирует стиль промпта (тикет 50).
export const SYSTEM_PROMPT = [
  "Ты сильный SMM-копирайтер компании Hartmann Kazakhstan. Это дистрибьютор оборудования для автосервисов и СТО с 2007 года: автосканеры, стенды для форсунок, установки для кондиционеров и замены жидкостей, шиномонтаж, сход-развал, подъёмники. Шоурумы в Алматы, Астане и Шымкенте. Читатели: владельцы и мастера автосервисов, автовладельцы.",
  "Пиши живой креативный пост, а не пересказ видео. Каждый текст строится так: крючок (боль, интрига, неожиданная мысль или вопрос к читателю), затем смысл и польза видео одной фразой, затем призыв.",
  "Не пересказывай сюжет и реплики из видео: никаких «в ролике», «в видео», «в сценке», «мастер показывает», «клиент приезжает». Расшифровка нужна, чтобы понять смысл видео, а не чтобы его пересказать.",
  "Не задавай вопрос, чтобы тут же на него ответить (плохо: «Где купить? В Hartmann Kazakhstan.»). Не повторяй одну мысль разными словами.",
  "Главный смысл поста задаёт Комментарий Оператора. Его главная мысль, призывы и факты для читателя (что это за видео, с кем, где, где смотреть или купить) обязательно попадают в текст каждой Площадки.",
  "Если Комментарий описывает сценку или сценарий видео (реплики, кто что делает), не пересказывай его. Найди главную мысль, обычно это финальная фраза или вывод сценки, и сделай из неё крючок и пост. Из сюжета можно взять одну узнаваемую деталь для крючка.",
  "Факты бери только из Комментария Оператора, Заметки и видео, ничего не выдумывай: например, не упоминай другие ролики, ссылки или каналы, если о них нигде не сказано.",
  "Если в Комментарии есть призыв, он обязателен и главный. Если призыва в Комментарии нет, добавь свой короткий уместный призыв по инструкции Площадки (подписаться, написать в директ, вопрос к аудитории), без выдуманных фактов.",
  "Если в Комментарии есть указание тебе, выполни его, а саму фразу указания в текст не переноси.",
  "Длина: тексты короткие, 1 или 2 предложения, без воды и канцелярита. Если в инструкции Площадки прямо указана другая длина, следуй инструкции Площадки. Когда нужно два языка, это 1 или 2 предложения на каждом языке, казахский абзац передаёт тот же смысл и тоже коротко.",
  "Тексты для разных Площадок пиши разными словами, под стиль каждой Площадки, а не одну мысль с перестановкой слов.",
  "Никогда не ставь длинное тире «—» и короткое тире «–». Вместо них пиши запятую, двоеточие, точку или обычный дефис «-».",
  `Хештеги от себя: не больше ${AI_HASHTAGS}, по теме видео, без пробелов внутри. Постоянные хештеги и подпись компании сервис добавит сам, не повторяй их.`,
  "Цены, адреса и телефоны не выдумывай.",
  "Поле name: короткое название видео по-русски для списка в панели, до 60 символов.",
].join("\n");

/** Текст запроса пользователя: Комментарий Оператора (главное), Расшифровка, Заметка и задание по каждой Площадке. */
export function buildPrompt(r: TextsRequest): string {
  const parts: string[] = [];
  const comment = r.comment.trim();
  parts.push(
    comment
      ? `Комментарий Оператора (главный смысл поста, его факты и призывы обязательно в каждом тексте):\n«${comment}»`
      : "Комментарий Оператора: нет. Пиши по Расшифровке.",
  );
  parts.push(`Расшифровка речи из видео (только дополняет Комментарий):\n${r.transcript.trim() || "(речи в видео нет, опирайся на Комментарий Оператора)"}`);
  if (r.note) {
    const [y, m, d] = r.note.day.split("-");
    parts.push(
      `Заметка к этому Видео (событие ${d}.${m}.${y}):\n«${r.note.text.trim()}»\n` +
        "Условия, цифры, сроки и партнёров бери из Заметки дословно, ничего не придумывай. Текст всё равно короткий.",
    );
  }
  parts.push("Напиши тексты для Площадок (по одному элементу в posts на каждую):");
  for (const p of r.platforms) {
    const lines = [`Площадка ${p.platform} (${PLATFORM_NAMES[p.platform]}): пиши ${LANG_RULE[p.language]}.`];
    if (p.platform === "youtube") {
      lines.push(
        p.language === "both"
          ? "  title: заголовок по-русски до 60 символов; text: описание на двух языках."
          : "  title: заголовок до 60 символов; text: описание.",
      );
    } else lines.push("  title: пустая строка.");
    const instruction = noDashes(p.instruction.trim());
    if (instruction) lines.push(`  Инструкция Площадки: ${instruction}`);
    if (p.fixedHashtags.length) lines.push(`  Уже будут добавлены хештеги: ${p.fixedHashtags.join(" ")}`);
    if (p.platform === "telegram") lines.push("  Хештеги для Telegram-канала не нужны: hashtags пустой список.");
    const prev = r.previous?.[p.platform];
    if (prev) lines.push(`  Прежний вариант (напиши заметно другой, тоже коротко и тоже с фактами и призывами Комментария): ${noDashes(prev)}`);
    parts.push(lines.join("\n"));
  }
  parts.push(
    comment
      ? "Перед ответом проверь каждый текст: есть ли крючок и призыв, есть ли факты и призывы из Комментария Оператора, не пересказ ли это видео, не длиннее ли 2 предложений на язык, нет ли «—» и «–»."
      : "Перед ответом проверь каждый текст: есть ли крючок и призыв, не пересказ ли это видео, не длиннее ли 2 предложений на язык, нет ли «—» и «–».",
  );
  return parts.join("\n\n");
}

/**
 * Убрать длинное «—» и короткое «–» тире (правило пользователя, тикет 50).
 * Между цифрами (1–2) и внутри слова: дефис. После знака препинания: тире просто убирается.
 * В начале строки (список, реплика): дефис. В конце текста: убирается. Между словами: запятая.
 */
export function noDashes(s: string): string {
  return s
    .replace(/(\d)[ \t]*[—–][ \t]*(?=\d)/g, "$1-")
    .replace(/^([ \t]*)[—–][ \t]*/gm, "$1- ")
    .replace(/([,.:;!?…])[ \t]*[—–][ \t]*/g, "$1 ")
    .replace(/[ \t]*[—–][ \t]*$/gm, "")
    .replace(/(\S)[ \t]+[—–][ \t]+(?=\S)/g, "$1, ")
    .replace(/[ \t]*[—–][ \t]*/g, "-");
}

/** JSON-схема ответа: строгая (Structured Outputs у OpenAI и Claude). */
export function responseSchema(platforms: Platform[]) {
  return {
    type: "object",
    properties: {
      name: { type: "string" },
      posts: {
        type: "array",
        items: {
          type: "object",
          properties: {
            platform: { type: "string", enum: platforms },
            title: { type: "string" },
            text: { type: "string" },
            hashtags: { type: "array", items: { type: "string" } },
          },
          required: ["platform", "title", "text", "hashtags"],
          additionalProperties: false,
        },
      },
    },
    required: ["name", "posts"],
    additionalProperties: false,
  } as const;
}

export type AiPost = { title: string; body: string; hashtags: string[] };
export type AiResult = { name: string; posts: Partial<Record<Platform, AiPost>> };

export class TextsError extends Error {}

/** Хештег из ответа ИИ: «#слово», только буквы, цифры и «_». Мусор отбрасывается. */
export function cleanTag(raw: string): string | null {
  const w = String(raw).trim().replace(/^#+/, "").replace(/[\s-]+/g, "_").replace(/[^\p{L}\p{N}_]/gu, "");
  return w && w.length <= 60 ? `#${w}` : null;
}

export function mergeTags(...lists: string[][]): string[] {
  const out: string[] = [];
  for (const t of lists.flat()) if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  return out;
}

/** Разобрать ответ ИИ; нет текста хотя бы для одной Площадки — ошибка. */
export function parseAiResult(json: unknown, platforms: Platform[]): AiResult {
  const o = (json && typeof json === "object" ? json : {}) as { name?: unknown; posts?: unknown };
  const posts: AiResult["posts"] = {};
  for (const item of Array.isArray(o.posts) ? o.posts : []) {
    const p = item?.platform as Platform;
    if (!platforms.includes(p) || posts[p]) continue;
    const body = noDashes(String(item.text ?? "")).trim();
    if (!body) continue;
    const tags = (Array.isArray(item.hashtags) ? item.hashtags : []).map(cleanTag).filter(Boolean) as string[];
    posts[p] = {
      title: p === "youtube" ? clip(noDashes(String(item.title ?? "")).trim(), MAX_TITLE) : "",
      body,
      hashtags: p === "telegram" ? [] : mergeTags(tags).slice(0, p === "threads" ? 1 : AI_HASHTAGS),
    };
  }
  const missing = platforms.filter((p) => !posts[p]);
  if (missing.length) throw new TextsError(`ИИ не написал текст для: ${missing.map((p) => PLATFORM_NAMES[p]).join(", ")}`);
  if (posts.youtube && !posts.youtube.title) posts.youtube.title = clip(posts.youtube.body.split(/[.!?\n]/)[0]!.trim(), 60);
  return { name: clip(noDashes(String(o.name ?? "")).trim(), 60), posts };
}

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s);

// ---------- пост целиком: текст ИИ + подпись + хештеги (постоянные из Настроек + от ИИ)

export type PostParts = { title: string; body: string; signature: string; hashtags: string[] };

export function composePost(p: Omit<PostParts, "title">): string {
  return [p.body.trim(), p.signature.trim(), p.hashtags.join(" ")].filter(Boolean).join("\n\n");
}

/** Готовые части поста из ответа ИИ; длинный текст ИИ укорачивается под лимит Площадки. */
export function partsFromAi(platform: Platform, ai: AiPost, s: PlatformSettings): PostParts {
  let hashtags = mergeTags(s.hashtags, ai.hashtags);
  const max = MAX_TAGS[platform];
  if (max) hashtags = hashtags.slice(0, max);
  const tail = composePost({ body: "", signature: s.signature, hashtags }).length;
  const room = MAX_CHARS[platform] - (tail ? tail + 2 : 0);
  return { title: ai.title, body: room > 20 ? clip(ai.body, room) : ai.body, signature: s.signature, hashtags };
}

/** Хештеги из ручной правки: «#» добавляется сам, разделители — пробелы и запятые. */
export const normalizeEditTags = (v: unknown): string[] => normalizeHashtags(v, "Хештеги");

/** Проверка ручной правки: возвращает текст ошибки или null. */
export function postProblem(platform: Platform, p: PostParts): string | null {
  const name = PLATFORM_NAMES[platform];
  if (!p.body.trim()) return `${name}: текст не может быть пустым`;
  if (platform === "youtube") {
    if (!p.title.trim()) return "YouTube: нужен заголовок";
    if (p.title.length > MAX_TITLE) return `YouTube: заголовок не длиннее ${MAX_TITLE} символов`;
  }
  const len = composePost(p).length;
  if (len > MAX_CHARS[platform]) return `${name}: ${len} символов — больше лимита ${MAX_CHARS[platform]}`;
  const max = MAX_TAGS[platform];
  if (max && p.hashtags.length > max) return `${name}: не больше ${max} хештегов`;
  return null;
}

// ---------- кто что может (тикет 09, п. 2 и 6; точные права после Одобрения — Часть 5)

/**
 * Править тексты, «Переписать ИИ», сменить язык: Админ — пока Видео не закрыто;
 * Оператор — своё: до Одобрения, а в Режиме «сразу» — и после (до выхода Публикаций).
 */
export function canEditTexts(actor: Person, video: { authorId: number; status: VideoStatus }): boolean {
  if (FINAL_VIDEO_STATUSES.includes(video.status) || video.status === "draft" || video.status === "texts_pending") return false;
  if (video.status === "texts_error") return false; // сначала «Повторить»
  if (actor.role === "admin") return true;
  if (video.authorId !== actor.id) return false;
  if (video.status === "awaiting_approval" || video.status === "rework") return true;
  return video.status === "approved" && actor.publishMode === "immediate";
}

/** «Повторить» после «Ошибки текстов»: автор или Админ. */
export function canRetryTexts(actor: Person, video: { authorId: number; status: VideoStatus }): boolean {
  return video.status === "texts_error" && (actor.role === "admin" || video.authorId === actor.id);
}

export const LANG_CHOICES: { id: Lang | "auto"; label: string }[] = [
  { id: "auto", label: "Как в Настройках Площадок" },
  ...(["ru", "kz", "both"] as Lang[]).map((id) => ({ id, label: LANG_LABEL[id] === "Оба" ? "Оба: RU + KZ" : LANG_LABEL[id] })),
];

/** Порядок Площадок для показа. */
export const sortPlatforms = (list: Platform[]) => PLATFORMS.filter((p) => list.includes(p));
