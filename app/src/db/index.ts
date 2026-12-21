import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrations as allMigrations, type Migration } from "./migrations.ts";

export type Db = DatabaseSync;

export function openDb(file: string): Db {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  return db;
}

/** Применяет недостающие миграции по порядку. Каждая — в своей транзакции. Возвращает номера применённых. */
export function migrate(db: Db, migrations: Migration[] = allMigrations): number[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  const ids = [...migrations.map((m) => m.id)];
  if (new Set(ids).size !== ids.length || ids.some((id, i) => i > 0 && id <= ids[i - 1]!)) {
    throw new Error("Миграции должны идти по возрастанию номеров без повторов");
  }
  const applied: number[] = [];
  for (const m of migrations) {
    // BEGIN IMMEDIATE: если web и worker стартуют одновременно, второй подождёт и увидит запись первого.
    db.exec("BEGIN IMMEDIATE");
    try {
      const done = db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(m.id);
      if (!done) {
        db.exec(m.sql);
        db.prepare("INSERT INTO schema_migrations (id, name) VALUES (?, ?)").run(m.id, m.name);
        applied.push(m.id);
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw new Error(`Миграция ${m.id} (${m.name}) не применилась: ${(e as Error).message}`);
    }
  }
  return applied;
}

export function schemaVersion(db: Db): number {
  const row = db.prepare("SELECT MAX(id) AS v FROM schema_migrations").get() as { v: number | null };
  return row.v ?? 0;
}
