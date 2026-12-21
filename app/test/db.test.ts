import { describe, expect, it } from "vitest";
import { migrate, openDb, schemaVersion } from "../src/db/index.ts";

describe("миграции базы", () => {
  it("применяются сами и не повторяются", () => {
    const db = openDb(":memory:");
    expect(migrate(db).length).toBeGreaterThan(0);
    expect(migrate(db)).toEqual([]);
    expect(schemaVersion(db)).toBeGreaterThan(0);
  });
  it("новый Оператор по умолчанию — «после Одобрения»", () => {
    const db = openDb(":memory:");
    migrate(db);
    db.prepare("INSERT INTO people (role, display_name) VALUES ('operator', 'Аян')").run();
    const row = db.prepare("SELECT publish_mode FROM people").get() as { publish_mode: string };
    expect(row.publish_mode).toBe("after_approval");
  });
  it("сломанная миграция откатывается целиком", () => {
    const db = openDb(":memory:");
    const bad = [{ id: 1, name: "bad", sql: "CREATE TABLE a (x INTEGER); SELECT * FROM нет_такой;" }];
    expect(() => migrate(db, bad)).toThrow(/Миграция 1/);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'a'").get()).toBeUndefined();
  });
});
