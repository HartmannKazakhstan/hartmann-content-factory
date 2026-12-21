// Права Админа и Оператора на Видео и Публикации (тикет 09, п. 3 и 6).
import type { Person } from "./types.ts";
import type { VideoStatus } from "./video.ts";
import { canEditPublishedTexts, type PublicationStatus } from "./publication.ts";
import type { Platform } from "./types.ts";

export type VideoRef = { authorId: number; status: VideoStatus };
export type PublicationRef = { platform: Platform; status: PublicationStatus };

export function canSeeVideo(actor: Person, video: VideoRef): boolean {
  return actor.role === "admin" || video.authorId === actor.id;
}

export function canChangeSettings(actor: Person): boolean {
  return actor.role === "admin";
}

export function canApprove(actor: Person, video: VideoRef): boolean {
  return actor.role === "admin" && video.status === "awaiting_approval";
}

/** Править тексты, переносить или отменять Публикацию. */
export function canEditPublication(actor: Person, video: VideoRef, pub: PublicationRef): boolean {
  if (pub.status === "cancelled") return false;
  if (pub.status === "published") {
    // После выхода — только Админ и только там, где API Площадки позволяет.
    return actor.role === "admin" && canEditPublishedTexts(pub.platform);
  }
  if (actor.role === "admin") return true;
  if (video.authorId !== actor.id) return false;
  if (actor.publishMode === "immediate") return pub.status !== "publishing";
  // «После Одобрения»: только до Одобрения.
  return video.status === "texts_pending" || video.status === "awaiting_approval" || video.status === "rework";
}

/** Оператор может отозвать своё Видео до Одобрения. */
export function canWithdraw(actor: Person, video: VideoRef): boolean {
  return video.authorId === actor.id && (video.status === "awaiting_approval" || video.status === "rework");
}
