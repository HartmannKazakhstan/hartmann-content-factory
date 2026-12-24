// Экран «Ключи» (тикет 11): группы ключей и запись значения в .env. Значения нигде не показываются.

export type KeyDef = { name: string; label: string; hint?: string };
export type KeyGroup = { id: string; title: string; note?: string; keys: KeyDef[] };

export const KEY_GROUPS: KeyGroup[] = [
  {
    id: "ai",
    title: "ИИ · OpenAI",
    note: "Нужен всегда: расшифровка звука Видео идёт только через OpenAI.",
    keys: [{ name: "OPENAI_API_KEY", label: "API-ключ", hint: "sk-…" }],
  },
  {
    id: "anthropic",
    title: "ИИ · Claude (Anthropic)",
    note: "Нужен, если в «Модели ИИ» для текстов выбрана модель Claude.",
    keys: [{ name: "ANTHROPIC_API_KEY", label: "API-ключ", hint: "sk-ant-…" }],
  },
  {
    id: "meta",
    title: "Meta · Instagram, Facebook, Threads",
    keys: [
      { name: "META_APP_ID", label: "ID приложения" },
      { name: "META_APP_SECRET", label: "Секрет приложения" },
    ],
  },
  {
    id: "threads",
    title: "Meta · Threads",
    note: "У Threads свои ID и секрет (кабинет Meta → Threads API), ключи Meta не подходят.",
    keys: [
      { name: "THREADS_APP_ID", label: "Threads App ID" },
      { name: "THREADS_APP_SECRET", label: "Threads App Secret" },
    ],
  },
  {
    id: "google",
    title: "Google · YouTube",
    keys: [
      { name: "GOOGLE_CLIENT_ID", label: "Client ID", hint: "….apps.googleusercontent.com" },
      { name: "GOOGLE_CLIENT_SECRET", label: "Client Secret" },
    ],
  },
  { id: "buffer", title: "TikTok через Buffer", keys: [{ name: "BUFFER_ACCESS_TOKEN", label: "Токен Buffer" }] },
  {
    id: "telegram",
    title: "Telegram",
    note: "После записи api_id и api_hash сервис перезапускает локальный Bot API.",
    keys: [
      { name: "TELEGRAM_BOT_TOKEN", label: "Токен бота", hint: "123456:ABC…" },
      { name: "TELEGRAM_API_ID", label: "api_id", hint: "только цифры" },
      { name: "TELEGRAM_API_HASH", label: "api_hash", hint: "32 знака" },
    ],
  },
  { id: "apify", title: "Apify · Подборка идей, подписчики TikTok", keys: [{ name: "APIFY_TOKEN", label: "Токен Apify" }] },
];

export const KEY_NAMES = new Set(KEY_GROUPS.flatMap((g) => g.keys.map((k) => k.name)));

/**
 * Токены Площадок (тикет 30): их пишет в .env сам сервис после входа Админа в аккаунт Площадки.
 * На экране «Ключи» их нет и вручную они не вводятся.
 */
export const TOKEN_NAMES = new Set([
  "GOOGLE_REFRESH_TOKEN", // YouTube: бессрочный, пока приложение Google «In production»
  "META_USER_TOKEN", // Instagram: токен пользователя Facebook, ~60 дней
  "META_PAGE_TOKEN", // Facebook: токен Страницы, бессрочный
  "THREADS_TOKEN", // Threads: 60 дней, продлевается сам
]);

export function groupOfKey(name: string): KeyGroup | undefined {
  return KEY_GROUPS.find((g) => g.keys.some((k) => k.name === name));
}

/** Проблема со значением ключа или null. Кавычки, пробелы и переводы строк в .env не пускаем. */
export function keyValueProblem(name: string, value: string): string | null {
  if (!KEY_NAMES.has(name)) return "Такого ключа нет";
  if (!value) return "Пустое значение";
  if (value.length > 4096) return "Слишком длинное значение";
  if (!/^[\x21-\x7e]+$/.test(value) || /["'`\\$#]/.test(value)) {
    return "В значении недопустимые символы (пробел, кавычки, $, #, \\) — скопируйте ключ ещё раз";
  }
  if (name === "TELEGRAM_API_ID" && !/^\d{3,12}$/.test(value)) return "api_id — только цифры";
  if (name === "TELEGRAM_API_HASH" && !/^[0-9a-f]{32}$/i.test(value)) return "api_hash — 32 знака 0-9 a-f";
  if (name === "TELEGRAM_BOT_TOKEN" && !/^\d+:[\w-]{30,}$/.test(value)) return "Токен бота выглядит как 123456:ABC…";
  return null;
}

/** Заменяет строку `NAME=…` в тексте .env или дописывает её в конец. Остальные строки не трогает. */
export function setEnvLine(text: string, name: string, value: string): string {
  const lines = text.length ? text.replace(/\r\n/g, "\n").split("\n") : [];
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const re = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`);
  let found = false;
  const out = lines.map((l) => {
    if (re.test(l)) {
      found = true;
      return `${name}=${value}`;
    }
    return l;
  });
  if (!found) out.push(`${name}=${value}`);
  return out.join("\n") + "\n";
}

/** Разбирает .env (KEY=value, комментарии, кавычки) — нужно, чтобы знать, какие ключи заданы. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    let v = m[2]!.trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]!] = v;
  }
  return out;
}
