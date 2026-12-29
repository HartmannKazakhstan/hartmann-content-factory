// Тикет 51 (A): правка текста на экране «Одобрение» и в карточке не затирает то, что написал ИИ.
import { describe, expect, it } from "vitest";
import { changedDraft, editDraft, fieldsOf, liveDrafts } from "../web/drafts.ts";
import type { TextItem } from "../web/screens/videos.tsx";

const item = (platform: TextItem["platform"], body: string, updatedAt = "t1", working = false): TextItem => ({
  platform, language: "ru", languageLabel: "RU", title: "", body, signature: "", hashtags: ["#авто"], full: body, model: "m", editedBy: null, updatedAt, working, error: null,
});

describe("черновик правки (тикет 51)", () => {
  it("не трогали — черновика нет, на экране текст с сервера, сохранять нечего", () => {
    expect(liveDrafts({}, [item("youtube", "Старый")])).toEqual({});
    expect(changedDraft(item("youtube", "Старый"), undefined)).toBeNull();
    expect(changedDraft(item("youtube", "Старый"), editDraft(item("youtube", "Старый"), undefined, {}))).toBeNull();
  });
  it("поменяли — сохраняется правка без служебных полей", () => {
    const i = item("youtube", "Старый");
    const d = editDraft(i, editDraft(i, undefined, { body: "Мой" }), { hashtags: "#сто" });
    expect(changedDraft(i, d)).toEqual({ ...fieldsOf(i), body: "Мой", hashtags: "#сто" });
  });
  it("ИИ пишет или уже написал новый — прежняя правка не сохраняется поверх", () => {
    const d = editDraft(item("youtube", "Старый"), undefined, { body: "Старый с правкой" });
    expect(changedDraft(item("youtube", "Старый", "t1", true), d)).toBeNull();
    expect(changedDraft(item("youtube", "Новый от ИИ", "t2"), d)).toBeNull();
  });
  it("переписали одну Площадку — правка другой остаётся", () => {
    const drafts = {
      youtube: editDraft(item("youtube", "Старый"), undefined, { body: "Правка YouTube" }),
      telegram: editDraft(item("telegram", "Старый"), undefined, { body: "Правка Telegram" }),
    };
    const items = [item("youtube", "Старый", "t1", true), item("telegram", "Старый")];
    expect(Object.keys(liveDrafts(drafts, items))).toEqual(["telegram"]);
    expect(liveDrafts({ telegram: drafts.telegram }, items)).toEqual({ telegram: drafts.telegram });
  });
});
