// Подборка идей: проверка темы (тикет 41, доработка 29.12.2026). Просмотры и слова в подписи не говорят, о чём ролик:
// решает дешёвая модель. Сначала по подписи (убираем только явно чужое), потом по речи и обложке.
import { MATERIAL, NO_DASH, cut } from "./digest-ideas.ts";
import { SOURCE_NAMES, type FoundVideo, type SourceId } from "./digest.ts";
import { TextsError } from "./texts.ts";

/** Проверка — Claude Sonnet 5.6: её же оставляет Потолок расходов на 100 %. */
export const TOPIC_MODEL = "claude-sonnet-5-6";
/** Примерный расход на проверку за выпуск, $: оценка по объёму запросов, на настоящих выпусках не проверена. */
export const TOPIC_CHECK_USD = 0.2;
/** По подписям смотрим запас: во столько раз больше роликов, чем войдёт в выпуск. */
export const TOPIC_DEPTH = 4;
/** Сколько раз добираем замену отсеянным: дальше выпуск выходит короче. */
export const TOPIC_ROUNDS = 3;

/** Мы продаём оборудование: такой ролик в отборе весит, как будто просмотров вдвое больше. Сервис и юмор остаются, но при прочих равных ниже. */
export const EQUIPMENT_WEIGHT = 2;

/** text undefined — расшифровку ещё не брали; null — взяли, речи нет. */
export type TopicVideo = { video: FoundVideo; topic: string; text?: string | null };
export type TopicVerdict = { about: "equipment" | "service" | "no" | "unclear"; why: string };
/** Отсеянный ролик: хранится в выпуске, чтобы ошибки проверки было видно. by — по чему решили. */
export type DroppedVideo = { key: string; source: SourceId; url: string; title: string; topic: string; query: string; by: "caption" | "content"; why: string };

export const TOPIC_SYSTEM = [
  "Ты отбираешь чужие короткие видео для Hartmann Kazakhstan: компания продаёт оборудование для автосервисов, диагностики и чип-тюнинга.",
  "Главный вопрос по каждому ролику: можно ли по нему придумать идею, которая показывает оборудование для автосервиса или помогает его продать?",
  "equipment: видно или обсуждают оборудование и инструмент для сервиса: сканеры, стенды, программаторы, оснащение поста. Работа с ним, обзор, сравнение, ошибка при выборе, диагностика прибором, ремонт, где важна роль инструмента. Реклама такого товара тоже сюда.",
  "service: про автосервис без оборудования в главной роли: ремонт и обслуживание, поломка и её причина, механики, мастера, ситуации с клиентами. Шутка, скетч, мультик на эту тему тоже сюда.",
  "no: ролик про другое. Машина в кадре или слово «машина» темой не считаются: просто красивые машины, угон и поиск машины, полиция, аварии, погода, пробки, новости, путешествия, аттракционы, обзор машины для покупателя, советы водителям без связи с сервисом или оборудованием это no.",
  "unclear: по тому, что дано, понять нельзя.",
  "Необычная, рекламная или загадочная подпись без слов про авто это ещё не no. Смысл может быть в речи и на обложке, их слова важнее подписи.",
  "Тема и запрос только говорят, как ролик нашли. Они не доказывают, что он подходит.",
  "Язык ролика любой. В why напиши по-русски одно короткое предложение: о чём ролик.",
  NO_DASH,
  MATERIAL,
].join("\n");

export function topicPrompt(list: TopicVideo[]): string {
  const early = list.every((x) => x.text === undefined);
  return [
    ...list.map(({ video: v, topic, text }, i) =>
      [
        `Ролик ${i + 1}. ${SOURCE_NAMES[v.source]}, Тема «${topic}», запрос «${cut(v.query.text, 60)}», автор ${cut(v.author, 60)}.`,
        `Подпись: «${cut(v.caption, 400) || "нет"}»`,
        ...(v.hashtags.length ? [`Хештеги: ${cut(v.hashtags.join(" "), 300)}`] : []),
        ...(text === undefined ? [] : [`Речь: «${cut(text ?? "", 1500) || "расшифровки нет"}»`]),
      ].join("\n")),
    early
      ? "Речи и обложек пока нет, их проверят позже. Ставь no, только если уже по подписи точно видно, что ролик про другое. Сомневаешься: unclear."
      : "Это последняя проверка. Решай по речи и обложке вместе с подписью. unclear ставь, только если данных правда не хватает.",
    `Ответь по каждому ролику: их ${list.length}. В поле video поставь номер ролика.`,
  ].join("\n\n");
}

const ABOUT = ["equipment", "service", "no", "unclear"];

export const topicSchema = () =>
  ({
    type: "object",
    properties: {
      verdicts: {
        type: "array",
        items: {
          type: "object",
          properties: { video: { type: "integer" }, why: { type: "string" }, about: { type: "string", enum: ABOUT } },
          required: ["video", "why", "about"],
          additionalProperties: false,
        },
      },
    },
    required: ["verdicts"],
    additionalProperties: false,
  }) as const;

/** Номер ролика → решение. О ком ИИ промолчал, тот не отсеивается; ни одного ответа — ошибка. */
export function parseTopicVerdicts(json: unknown, count: number): Map<number, TopicVerdict> {
  const list = (json as { verdicts?: unknown } | null)?.verdicts;
  const out = new Map<number, TopicVerdict>();
  for (const r of Array.isArray(list) ? list : []) {
    const n = Number(r?.video);
    if (Number.isInteger(n) && n >= 1 && n <= count && ABOUT.includes(r?.about)) out.set(n, { about: r.about, why: cut(String(r?.why ?? ""), 160) });
  }
  if (!out.size) throw new TextsError("ИИ не ответил, о чём ролики");
  return out;
}
