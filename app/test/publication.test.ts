import { describe, expect, it } from "vitest";
import { afterFailedAttempt, canEditPublishedTexts, canMovePublication } from "../src/domain/publication.ts";

describe("статусы Публикации", () => {
  it("3 автоповтора, потом Ошибка", () => {
    expect(afterFailedAttempt(1, false)).toBe("publishing");
    expect(afterFailedAttempt(3, false)).toBe("publishing");
    expect(afterFailedAttempt(4, false)).toBe("error");
  });
  it("истёк доступ → Ждёт подключения Площадки, после переподключения — снова в план", () => {
    expect(afterFailedAttempt(1, true)).toBe("waiting_connection");
    expect(canMovePublication("waiting_connection", "scheduled")).toBe(true);
  });
  it("вышедшую нельзя отменить", () => {
    expect(canMovePublication("published", "cancelled")).toBe(false);
  });
  it("правка после выхода — только YouTube, Facebook, Telegram (тикет 14)", () => {
    expect(canEditPublishedTexts("youtube")).toBe(true);
    expect(canEditPublishedTexts("telegram")).toBe(true);
    expect(canEditPublishedTexts("instagram")).toBe(false);
    expect(canEditPublishedTexts("tiktok")).toBe(false);
  });
});
