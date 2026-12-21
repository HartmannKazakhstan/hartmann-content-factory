import { expect, it } from "vitest";
it("нарочно сломанный тест (проверка красной проверки, тикет 22)", () => {
  expect(1 + 1).toBe(3);
});
