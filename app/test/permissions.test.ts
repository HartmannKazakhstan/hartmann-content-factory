import { describe, expect, it } from "vitest";
import { canApprove, canChangeSettings, canEditPublication, canSeeVideo, canWithdraw } from "../src/domain/permissions.ts";
import type { Person } from "../src/domain/types.ts";

const admin: Person = { id: 1, role: "admin", publishMode: "after_approval" };
const careful: Person = { id: 2, role: "operator", publishMode: "after_approval" };
const fast: Person = { id: 3, role: "operator", publishMode: "immediate" };
const planned = { platform: "instagram" as const, status: "scheduled" as const };

describe("права Админа и Оператора", () => {
  it("Оператор видит только свои Видео, Админ — все", () => {
    expect(canSeeVideo(careful, { authorId: 2, status: "draft" })).toBe(true);
    expect(canSeeVideo(careful, { authorId: 3, status: "draft" })).toBe(false);
    expect(canSeeVideo(admin, { authorId: 3, status: "draft" })).toBe(true);
  });
  it("настройки и Одобрение — только Админ", () => {
    expect(canChangeSettings(careful)).toBe(false);
    expect(canChangeSettings(admin)).toBe(true);
    expect(canApprove(careful, { authorId: 2, status: "awaiting_approval" })).toBe(false);
    expect(canApprove(admin, { authorId: 2, status: "awaiting_approval" })).toBe(true);
  });
  it("«после Одобрения»: Оператор правит только до Одобрения", () => {
    expect(canEditPublication(careful, { authorId: 2, status: "awaiting_approval" }, planned)).toBe(true);
    expect(canEditPublication(careful, { authorId: 2, status: "approved" }, planned)).toBe(false);
  });
  it("«сразу»: Оператор правит до выхода", () => {
    expect(canEditPublication(fast, { authorId: 3, status: "approved" }, planned)).toBe(true);
    expect(
      canEditPublication(fast, { authorId: 3, status: "approved" }, { platform: "instagram", status: "published" }),
    ).toBe(false);
  });
  it("после выхода Админ правит там, где позволяет API", () => {
    const v = { authorId: 3, status: "approved" as const };
    expect(canEditPublication(admin, v, { platform: "youtube", status: "published" })).toBe(true);
    expect(canEditPublication(admin, v, { platform: "threads", status: "published" })).toBe(false);
  });
  it("чужое Видео Оператор не трогает и не отзывает", () => {
    expect(canEditPublication(fast, { authorId: 2, status: "awaiting_approval" }, planned)).toBe(false);
    expect(canWithdraw(fast, { authorId: 2, status: "awaiting_approval" })).toBe(false);
    expect(canWithdraw(careful, { authorId: 2, status: "awaiting_approval" })).toBe(true);
  });
});
