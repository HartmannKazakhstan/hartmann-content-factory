// Подборка идей: отбор роликов с проверкой темы (тикет 41, доработка). Отсеянному сразу ищем замену; ИИ не ответил — выпуск выходит без проверки.
import { videoTitle } from "../domain/digest-ideas.ts";
import { EQUIPMENT_WEIGHT, TOPIC_DEPTH, TOPIC_ROUNDS, type DroppedVideo, type TopicVerdict, type TopicVideo } from "../domain/digest-topic.ts";
import { selectVideos, videoKey, type FoundVideo, type PickedVideo } from "../domain/digest.ts";
import type { IdeasSettings } from "../domain/settings.ts";
import { TextsError } from "../domain/texts.ts";
import { checkTopics, type AiImage } from "./ai.ts";
import type { Ctx } from "./context.ts";
import { fetchCover, imageMime, videoText, type VideoText } from "./digest-text.ts";

export type Selection = {
  videos: { video: PickedVideo; text: VideoText; cover: Buffer | null }[];
  dropped: DroppedVideo[];
  /** Почему проверка не прошла: в выпуске могут быть чужие ролики. */
  error: string | null;
};

export async function pickVideos(ctx: Ctx, found: FoundVideo[], s: IdeasSettings, shown: ReadonlySet<string>): Promise<Selection> {
  const now = ctx.now();
  const skip = new Set(shown);
  const passed = new Set<string>();
  const dropped: DroppedVideo[] = [];
  const texts = new Map<string, VideoText>();
  const covers = new Map<string, Buffer | null>();
  const equipment = new Set<string>();
  const weight = (v: FoundVideo) => (equipment.has(videoKey(v)) ? EQUIPMENT_WEIGHT : 1);
  const names = new Map(s.topics.map((t) => [t.id, t.name]));
  const topicOf = (v: FoundVideo) => names.get(v.query.topicId) ?? "";
  const done = (picked: PickedVideo[], error: string | null = null): Selection => ({
    videos: picked.map((video) => ({ video, text: texts.get(videoKey(video))!, cover: covers.get(videoKey(video)) ?? null })), dropped, error,
  });
  /** Запомнить решения и убрать чужие; вернуть, сколько убрали. */
  const judge = (list: PickedVideo[], verdicts: Map<number, TopicVerdict>, by: DroppedVideo["by"]) => {
    const before = dropped.length;
    list.forEach((v, i) => {
      const x = verdicts.get(i + 1);
      if (x?.about === "equipment") equipment.add(videoKey(v));
      if (x?.about === "service") equipment.delete(videoKey(v));
      if (x?.about !== "no") return;
      skip.add(videoKey(v));
      dropped.push({ key: videoKey(v), source: v.source, url: v.url, title: videoTitle(v), topic: topicOf(v), query: v.query.text, by, why: x.why });
    });
    return dropped.length - before;
  };

  if (s.autoOnly) {
    const list = selectVideos(found, { ...s, perTopic: s.perTopic * TOPIC_DEPTH, maxPerDigest: s.maxPerDigest * TOPIC_DEPTH }, skip, now);
    // Первый взгляд только экономит расшифровки: не вышло — каждый ролик всё равно проверим ниже.
    try {
      if (list.length) judge(list, await checkTopics(ctx, list.map((video) => ({ video, topic: topicOf(video) }))), "caption");
    } catch (e) {
      ctx.log(`Подборка: проверка по подписям не прошла: ${reason(e)}`);
    }
  }

  for (let round = 1; ; round++) {
    const picked = selectVideos(found, s, skip, now, weight);
    // Ссылки сборщиков временные: текст забираем сразу.
    for (const v of picked) if (!texts.has(videoKey(v))) texts.set(videoKey(v), await videoText(ctx, v));
    const todo = picked.filter((v) => !passed.has(videoKey(v)));
    if (!s.autoOnly || !todo.length) return done(picked);
    await Promise.all(todo.map(async (v) => covers.set(videoKey(v), await fetchCover(ctx, v.coverUrl))));
    let bad: number;
    try {
      bad = judge(todo, await look(ctx, todo.map((video) => ({ video, topic: topicOf(video), text: texts.get(videoKey(video))!.text })), covers), "content");
    } catch (e) {
      return done(picked, reason(e));
    }
    for (const v of todo) if (!skip.has(videoKey(v))) passed.add(videoKey(v));
    if (!bad) return done(picked);
    if (round === TOPIC_ROUNDS) return done(selectVideos(found.filter((v) => passed.has(videoKey(v))), s, skip, now, weight));
  }
}

/** По речи и обложкам; битая картинка не должна сорвать проверку: второй раз спрашиваем без них. */
async function look(ctx: Ctx, list: TopicVideo[], covers: Map<string, Buffer | null>): Promise<Map<number, TopicVerdict>> {
  const images = list.flatMap(({ video }, i): AiImage[] => {
    const b = covers.get(videoKey(video));
    const mime = b && imageMime(b);
    return mime ? [{ label: `Обложка ролика ${i + 1}:`, mime, data: b.toString("base64") }] : [];
  });
  try {
    return await checkTopics(ctx, list, images);
  } catch (e) {
    if (!images.length) throw e;
    return checkTopics(ctx, list);
  }
}

const reason = (e: unknown) => (e instanceof TextsError ? e.message : `сбой: ${(e as Error).message}`);
