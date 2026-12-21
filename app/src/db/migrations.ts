// Миграции базы: только добавлять новые в конец, старые не менять.
// Применяются сами при запуске (web и worker), см. migrate() в ./index.ts.
export type Migration = { id: number; name: string; sql: string };

export const migrations: Migration[] = [
  {
    id: 1,
    name: "people",
    sql: `
      CREATE TABLE people (
        id            INTEGER PRIMARY KEY,
        role          TEXT NOT NULL CHECK (role IN ('admin', 'operator')),
        display_name  TEXT NOT NULL,
        telegram_id   INTEGER UNIQUE,
        publish_mode  TEXT NOT NULL DEFAULT 'after_approval'
                      CHECK (publish_mode IN ('immediate', 'after_approval')),
        created_at    TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
];
