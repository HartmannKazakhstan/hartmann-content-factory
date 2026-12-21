// Адаптер Площадки (тикет 10): у каждой Площадки свой, выбирается в панели.
// В автотестах вместо настоящих API — FakeAdapter, наружу ничего не уходит.
import type { Platform } from "../domain/types.ts";

export type PublishInput = { videoPath: string; title?: string; description: string };
export type PublishResult = { ok: true; url: string } | { ok: false; error: string; accessExpired?: boolean };

export interface PlatformAdapter {
  readonly platform: Platform;
  publish(input: PublishInput): Promise<PublishResult>;
  check(): Promise<{ ok: boolean; message: string }>;
}

/** Заглушка для тестов и локального запуска: отвечает по сценарию, запоминает вызовы. */
export class FakeAdapter implements PlatformAdapter {
  calls: PublishInput[] = [];
  constructor(
    readonly platform: Platform,
    private script: PublishResult[] = [],
  ) {}
  async publish(input: PublishInput): Promise<PublishResult> {
    this.calls.push(input);
    return this.script.shift() ?? { ok: true, url: `https://example.test/${this.platform}/${this.calls.length}` };
  }
  async check() {
    return { ok: true, message: "заглушка" };
  }
}
