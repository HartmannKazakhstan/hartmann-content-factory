import { describe, expect, it } from "vitest";
import { pickPublishTime } from "../src/domain/slots.ts";

// 21.12.2026 10:00 по Алматы = 05:00 UTC
const now = new Date("2026-12-21T05:00:00Z");
const kz = (iso: string) => new Date(iso + "+05:00");

describe("Слоты", () => {
  it("ближайший свободный Слот сегодня", () => {
    expect(pickPublishTime({ kind: "next_slot" }, ["12:00", "19:00"], [], now)).toEqual(kz("2026-12-21T12:00:00"));
  });
  it("в один Слот — одна Публикация", () => {
    const taken = [kz("2026-12-21T12:00:00")];
    expect(pickPublishTime({ kind: "next_slot" }, ["12:00", "19:00"], taken, now)).toEqual(kz("2026-12-21T19:00:00"));
  });
  it("сегодня всё занято → завтра", () => {
    const taken = [kz("2026-12-21T12:00:00"), kz("2026-12-21T19:00:00")];
    expect(pickPublishTime({ kind: "next_slot" }, ["19:00", "12:00"], taken, now)).toEqual(kz("2026-12-22T12:00:00"));
  });
  it("у Площадки нет Слотов → сейчас", () => {
    expect(pickPublishTime({ kind: "next_slot" }, [], [], now)).toEqual(now);
  });
  it("точное время Слоты игнорирует, а прошедшее — сразу", () => {
    const at = kz("2026-12-21T15:30:00");
    expect(pickPublishTime({ kind: "exact", at }, ["12:00"], [], now)).toEqual(at);
    expect(pickPublishTime({ kind: "exact", at: kz("2026-12-21T09:00:00") }, ["12:00"], [], now)).toEqual(now);
  });
  it("неверный Слот — ошибка", () => {
    expect(() => pickPublishTime({ kind: "next_slot" }, ["25:00"], [], now)).toThrow();
  });
});
