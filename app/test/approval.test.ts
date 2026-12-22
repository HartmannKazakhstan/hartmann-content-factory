// Часть 5 «Одобрение и Режим публикации» (тикет 29): очередь, правка Площадок и времени, Одобрить,
// На Доработку (новый файл ответом боту), Отклонить, отзыв Оператором, Режим «сразу», права после Одобрения.
// ИИ — заглушка (AI_FAKE), Telegram — FakeTelegram.
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { decisionComment, normalizeApproval, waitLabel } from "../src/domain/approval.ts";
import type { Platform } from "../src/domain/types.ts";
import { handleUpdate } from "../src/services/bot.ts";
import { getPerson } from "../src/services/people.ts";
import { runNextTextJob } from "../src/services/texts.ts";
import { createVideo } from "../src/services/videos.ts";
import { ADMIN_TG, Browser, installAdmin, linkIn, makeApp, makeCtx, startPayload, tokenFrom, type T } from "./helpers.ts";

type App = Awaited<ReturnType<typeof makeApp>>;
const ERZHAN = { id: 7001, first_name: "Ержан" };
const MB = 1024 * 1024;

describe("правила Одобрения", () => {
  const now = new Date("2026-12-22T10:00:00Z");
  const all: Platform[] = ["youtube", "instagram", "tiktok", "telegram", "facebook", "threads"];
  it("точное время, которое прошло к Одобрению, — сразу; будущее остаётся", () => {
    expect(normalizeApproval({ platforms: ["youtube"], time: { kind: "exact", at: "2026-12-22T09:00:00Z" } }, all, 1, now).time).toEqual({ kind: "now" });
    expect(normalizeApproval({ platforms: ["youtube"], time: { kind: "exact", at: "2026-12-23T14:00:00Z" } }, all, 1, now).time)
      .toEqual({ kind: "exact", at: "2026-12-23T14:00:00.000Z" });
    expect(() => normalizeApproval({ platforms: [], time: { kind: "now" } }, all, 1, now)).toThrow(/хотя бы одну/);
  });
  it("для Доработки комментарий обязателен, причина отказа — нет", () => {
    expect(() => decisionComment("rework", "  ")).toThrow(/что поправить/);
    expect(decisionComment("rejected", "")).toBe("");
    expect(decisionComment("rework", " Перезапиши звук ")).toBe("Перезапиши звук");
  });
  it("сколько ждёт", () => {
    expect(waitLabel(new Date(now.getTime() - 20 * 60_000), now)).toBe("ждёт 20 мин");
    expect(waitLabel(new Date(now.getTime() - 14 * 3600_000), now)).toBe("ждёт 14 ч");
    expect(waitLabel(new Date(now.getTime() - 3 * 86400_000), now)).toBe("ждёт 3 дн");
  });
});

describe("Одобрение", () => {
  let t: T;
  let app: App;
  let admin: Browser;
  let erzhan: Browser;
  let erzhanId: number;

  beforeEach(async () => {
    t = makeCtx({ env: { TELEGRAM_BOT_TOKEN: "123:abc" } });
    t.config.aiFake = true;
    app = await makeApp(t);
    admin = await installAdmin(t, app);
    const inv = await admin.post("/api/invitations", { role: "operator" });
    await handleUpdate(t.ctx, t.telegram.makeUpdate(ERZHAN, `/start ${startPayload(inv.json.link)}`));
    erzhan = new Browser(app);
    const r = await erzhan.post("/api/auth/create-login", { token: tokenFrom(linkIn(t.telegram.lastTo(ERZHAN.id)!.text)!), login: "erzhan", password: "пароль-оператора-1" });
    expect(r.status).toBe(200);
    erzhanId = (t.db.prepare("SELECT id FROM people WHERE login = 'erzhan'").get() as { id: number }).id;
  });

  const runAll = async () => {
    while (await runNextTextJob(t.ctx)) {
      /* очередь */
    }
  };
  const newVideo = async (platforms: Platform[], time: any = { kind: "next_slot" }) => {
    const file = path.join(t.dir, `v-${Math.random()}.mov`);
    fs.writeFileSync(file, "video");
    const id = createVideo(t.ctx, getPerson(t.ctx, erzhanId)!, {
      source: "panel",
      comment: "Акцент на стабилизатор напряжения",
      file: { path: file, name: "IMG_1.MOV", size: 1000, probe: { container: "MOV", videoCodec: "HEVC", width: 1080, height: 1920, durationSec: 48 } },
      choice: { platforms, time },
    }).id;
    await runAll();
    return id;
  };
  const botFile = (name: string) => {
    const p = path.join(t.dir, `botapi-${Math.random().toString(36).slice(2)}-${name}`);
    fs.writeFileSync(p, "fake video bytes");
    return { id: `f-${name}-${Math.random()}`, name, size: 20 * MB, path: p };
  };
  const adminMsgs = () => t.telegram.outbox.filter((m) => m.chatId === ADMIN_TG).map((m) => m.text);

  it("1. Видео Оператора «после Одобрения» в очереди; Админ меняет Площадки и время и одобряет", async () => {
    const id = await newVideo(["youtube", "instagram", "telegram"]);
    let v = (await admin.get(`/api/videos/${id}`)).json;
    expect(v.status).toBe("awaiting_approval");
    expect(v.approval.can.decide).toBe(true);
    expect(adminMsgs().at(-1)).toMatch(/Видео ждёт Одобрения[\s\S]*Ержан[\s\S]*\/approval\//);

    const q = (await admin.get("/api/approval/queue")).json;
    expect(q.items).toEqual([expect.objectContaining({ id, author: "Ержан", wait: "ждёт 1 мин" })]);
    expect((await admin.get("/api/me")).json.approvalQueue).toBe(1);
    expect((await erzhan.get("/api/approval/queue")).status).toBe(403);
    expect((await erzhan.post(`/api/videos/${id}/approve`, { platforms: ["youtube"], time: { kind: "now" } })).status).toBe(403);

    // Админ добавляет Facebook и убирает Telegram: ИИ пишет текст для Facebook
    const choice = { platforms: ["youtube", "instagram", "facebook"], time: { kind: "exact", at: "2026-12-21T08:00:00Z" } };
    v = (await admin.post(`/api/videos/${id}/approval/proposal`, choice)).json;
    expect(v.platforms).toEqual(["youtube", "instagram", "facebook"]);
    expect(v.texts.items.find((i: any) => i.platform === "facebook")).toMatchObject({ working: true, body: "" });
    // Пока текст пишется — одобрить нельзя
    const early = await admin.post(`/api/videos/${id}/approve`, choice);
    expect(early.status).toBe(400);
    expect(early.json.message).toMatch(/Facebook/);
    await runAll();

    // Время 08:00 прошло к Одобрению — выход сразу
    v = (await admin.post(`/api/videos/${id}/approve`, choice)).json;
    expect(v).toMatchObject({ status: "approved", platforms: ["youtube", "instagram", "facebook"], time: { kind: "now" } });
    expect(v.approval.approvedAt).toBe("2026-12-21T09:00:00.000Z");
    expect(v.approval.decisions.map((d: any) => d.kind)).toEqual(["approved", "proposal"]);
    expect(v.approval.can.decide).toBe(false);
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Одобрено[\s\S]*YouTube — сразу[\s\S]*Facebook — сразу/);
    expect((await admin.get("/api/approval/queue")).json.items).toEqual([]);
    // Повторное решение — нельзя
    expect((await admin.post(`/api/videos/${id}/reject`, {})).status).toBe(400);
  });

  it("ближайший Слот: ориентир выхода по Слотам Площадки", async () => {
    const s = (await admin.get("/api/settings")).json.settings;
    s.platforms.youtube.slots = ["19:00"];
    expect((await admin.post("/api/settings", { settings: { platforms: s.platforms } })).status).toBe(200);
    const id = await newVideo(["youtube", "telegram"]);
    const v = (await admin.get(`/api/videos/${id}`)).json;
    expect(v.approval.exits).toEqual({ youtube: "21.12 19:00", telegram: "сразу" });
  });

  it("2. Доработка: комментарий в Telegram, новый файл ответом боту — снова ждёт Одобрения, старый файл в истории", async () => {
    const id = await newVideo(["youtube", "instagram"]);
    expect((await admin.post(`/api/videos/${id}/rework`, { comment: "" })).status).toBe(400);
    let v = (await admin.post(`/api/videos/${id}/rework`, { comment: "Перезапиши звук в начале — гудит компрессор" })).json;
    expect(v.status).toBe("rework");
    expect(v.approval.reworkComment).toBe("Перезапиши звук в начале — гудит компрессор");
    const msg = t.telegram.lastTo(ERZHAN.id)!;
    expect(msg.text).toMatch(/На Доработку[\s\S]*гудит компрессор[\s\S]*ответом на это сообщение/);
    // Оператор может править тексты на Доработке
    expect(v.texts.can.edit).toBe(true);
    expect((await erzhan.get(`/api/videos/${id}`)).json.approval.can).toMatchObject({ withdraw: true, resubmit: true, decide: false });

    // Новый файл ответом на сообщение о Доработке
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(ERZHAN, botFile("v2.mp4"), undefined, msg.messageId));
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/заменён: версия 2[\s\S]*снова ждёт Одобрения/);
    v = (await admin.get(`/api/videos/${id}`)).json;
    expect(v.status).toBe("awaiting_approval");
    expect(v.files.map((f: any) => f.version)).toEqual([2, 1]);
    expect(v.approval.decisions.map((d: any) => [d.kind, d.fileVersion])).toEqual([["resubmitted", 2], ["rework", 1]]);
    expect(adminMsgs().at(-1)).toMatch(/Снова ждёт Одобрения/);
    // Тексты сами не переписываются: решает Админ
    expect(v.approval.newFile).toBe(true);
    v = (await admin.post(`/api/videos/${id}/texts/by-file`, {})).json;
    expect(v.texts.workingAll).toBe(true);
    await runAll();
    v = (await admin.get(`/api/videos/${id}`)).json;
    expect(v.approval.newFile).toBe(false);
    expect(v.status).toBe("awaiting_approval");

    // Ещё раз на Доработку, Оператор поправил только тексты — «Снова на Одобрение»
    await admin.post(`/api/videos/${id}/rework`, { comment: "Короче текст в Instagram" });
    v = (await erzhan.post(`/api/videos/${id}/resubmit`, {})).json;
    expect(v.status).toBe("awaiting_approval");
    expect((await admin.get("/api/approval/queue")).json.items.map((i: any) => i.id)).toEqual([id]);
  });

  it("3. Отклонение с причиной; отзыв Оператором до Одобрения", async () => {
    const a = await newVideo(["youtube"]);
    const b = await newVideo(["instagram"]);
    let v = (await admin.post(`/api/videos/${a}/reject`, { comment: "Не наша тема" })).json;
    expect(v.status).toBe("rejected");
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Отклонено[\s\S]*Причина: Не наша тема/);
    expect(v.texts.can.edit).toBe(false);
    expect(v.can.replace).toBe(false);

    // Чужой Оператор не отзывает, Админ не отзывает чужое, автор — да
    expect((await admin.post(`/api/videos/${b}/withdraw`, {})).status).toBe(400);
    v = (await erzhan.post(`/api/videos/${b}/withdraw`, {})).json;
    expect(v.status).toBe("withdrawn");
    expect(v.approval.decisions[0]).toMatchObject({ kind: "withdrawn", by: "Ержан" });
    expect((await admin.post(`/api/videos/${b}/approve`, { platforms: ["instagram"], time: { kind: "now" } })).status).toBe(400);
    expect((await erzhan.post(`/api/videos/${b}/withdraw`, {})).status).toBe(400);
    expect((await admin.get("/api/approval/queue")).json.items).toEqual([]);
    // Журнал действий
    const log = t.db.prepare("SELECT action FROM audit_log ORDER BY id").all().map((r: any) => r.action);
    expect(log).toEqual(expect.arrayContaining(["video_rejected", "video_withdrawn"]));
  });

  it("4. Оператор в Режиме «сразу» — Видео не ждёт Админа; Видео Админа — без Одобрения", async () => {
    expect((await admin.post(`/api/people/${erzhanId}/publish-mode`, { mode: "immediate" })).status).toBe(200);
    const before = adminMsgs().length;
    const id = await newVideo(["youtube"]);
    const v = (await erzhan.get(`/api/videos/${id}`)).json;
    expect(v.status).toBe("approved");
    expect(v.approval.approvedAt).toBeNull();
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Тексты готовы[\s\S]*выход ближайший Слот/);
    expect(adminMsgs().slice(before).some((m) => /ждёт Одобрения/.test(m))).toBe(false);
    expect((await admin.get("/api/approval/queue")).json.items).toEqual([]);
    // В Режиме «сразу» Оператор правит тексты и после
    expect(v.texts.can.edit).toBe(true);
  });

  it("5. После Одобрения Оператор не может править, заменить файл, отозвать; Админ — может править", async () => {
    const id = await newVideo(["youtube", "instagram"]);
    await admin.post(`/api/videos/${id}/approve`, { platforms: ["youtube", "instagram"], time: { kind: "next_slot" } });
    const v = (await erzhan.get(`/api/videos/${id}`)).json;
    expect(v.texts.can.edit).toBe(false);
    expect(v.can.replace).toBe(false);
    expect(v.approval.can).toMatchObject({ withdraw: false, resubmit: false, rewriteByFile: false });
    const ig = v.texts.items.find((i: any) => i.platform === "instagram");
    expect((await erzhan.post(`/api/videos/${id}/texts/instagram`, { body: "моё", hashtags: "" })).json.message).toMatch(/уже нельзя/);
    expect((await erzhan.post(`/api/videos/${id}/texts/instagram/rewrite`, {})).status).toBe(400);
    expect((await erzhan.post(`/api/videos/${id}/texts/language`, { language: "kz" })).status).toBe(400);
    expect((await erzhan.post(`/api/videos/${id}/withdraw`, {})).status).toBe(400);
    // Ответом боту — тоже нельзя
    const approvedMsg = t.telegram.lastTo(ERZHAN.id)!;
    await handleUpdate(t.ctx, t.telegram.makeFileUpdate(ERZHAN, botFile("late.mp4"), undefined, approvedMsg.messageId));
    expect(t.telegram.lastTo(ERZHAN.id)!.text).toMatch(/Заменить файл уже нельзя/);
    // Админ правит
    const r = await admin.post(`/api/videos/${id}/texts/instagram`, { body: ig.body, signature: ig.signature, hashtags: ig.hashtags.join(" ") });
    expect(r.status).toBe(200);
  });
});
