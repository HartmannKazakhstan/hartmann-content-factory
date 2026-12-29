// Черновик правки текста Площадки (тикет 51). Он есть, только пока человек что-то поменял: иначе экран показывает
// текст с сервера. Черновик помнит, какой текст правили (base): ИИ написал новый — старая правка его не затрёт.
import type { TextItem } from "./screens/videos.tsx";

export type Fields = { title: string; body: string; signature: string; hashtags: string };
export type Draft = Fields & { base: string | null };

export const fieldsOf = (i: TextItem): Fields => ({ title: i.title, body: i.body, signature: i.signature, hashtags: i.hashtags.join(" ") });

/** Начать или продолжить правку. */
export const editDraft = (i: TextItem, d: Draft | undefined, patch: Partial<Fields>): Draft => ({ ...(d ?? { ...fieldsOf(i), base: i.updatedAt }), ...patch });

/** Правка ещё про этот текст: ИИ его не переписывает и с начала правки он не менялся. */
export const draftAlive = (i: TextItem | undefined, d: Draft): boolean => !!i && !i.working && i.updatedAt === d.base;

/** Что сохранять при уходе с шага: только живую правку, которая отличается от текста на сервере. */
export function changedDraft(i: TextItem | undefined, d: Draft | undefined): Fields | null {
  if (!i?.body || !d || !draftAlive(i, d)) return null;
  const { base: _, ...f } = d;
  const s = fieldsOf(i);
  return f.title === s.title && f.body === s.body && f.signature === s.signature && f.hashtags.trim() === s.hashtags.trim() ? null : f;
}

/** Пришли свежие тексты: правки, которые уже не про них, убрать, остальные (других Площадок) оставить. */
export function liveDrafts<T extends Partial<Record<string, Draft>>>(drafts: T, items: TextItem[]): T {
  const dead = Object.keys(drafts).filter((p) => !drafts[p] || !draftAlive(items.find((i) => i.platform === p), drafts[p]!));
  if (!dead.length) return drafts;
  const out = { ...drafts };
  for (const p of dead) delete out[p];
  return out;
}
