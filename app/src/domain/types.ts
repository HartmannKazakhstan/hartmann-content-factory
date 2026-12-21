export type Role = "admin" | "operator";
/** Режим публикации Оператора (тикет 09). Новый Оператор — «после Одобрения». */
export type PublishMode = "immediate" | "after_approval";
export type Platform = "youtube" | "instagram" | "tiktok" | "telegram" | "facebook" | "threads";
export const PLATFORMS: Platform[] = ["youtube", "instagram", "tiktok", "telegram", "facebook", "threads"];

export type Person = { id: number; role: Role; publishMode: PublishMode };
