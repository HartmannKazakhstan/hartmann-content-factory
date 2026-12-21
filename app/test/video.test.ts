import { describe, expect, it } from "vitest";
import { canMoveVideo, moveVideo, statusAfterTexts } from "../src/domain/video.ts";

describe("статусы Видео", () => {
  it("Оператор «после Одобрения» → Ждёт Одобрения", () => {
    expect(statusAfterTexts({ id: 2, role: "operator", publishMode: "after_approval" })).toBe("awaiting_approval");
  });
  it("Оператор «сразу» и Админ выходят без Одобрения", () => {
    expect(statusAfterTexts({ id: 2, role: "operator", publishMode: "immediate" })).toBe("approved");
    expect(statusAfterTexts({ id: 1, role: "admin", publishMode: "after_approval" })).toBe("approved");
  });
  it("Доработка ходит туда-обратно с Ждёт Одобрения", () => {
    expect(canMoveVideo("awaiting_approval", "rework")).toBe(true);
    expect(canMoveVideo("rework", "awaiting_approval")).toBe(true);
  });
  it("Отклонено и Завершено — финальные", () => {
    expect(() => moveVideo("rejected", "approved")).toThrow();
    expect(() => moveVideo("completed", "draft")).toThrow();
  });
  it("Черновик не уходит сам в публикацию", () => {
    expect(canMoveVideo("draft", "approved")).toBe(false);
  });
  it("Ошибка текстов — кнопка «Повторить»", () => {
    expect(canMoveVideo("texts_error", "texts_pending")).toBe(true);
  });
});
