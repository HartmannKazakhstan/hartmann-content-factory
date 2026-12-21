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
  {
    id: 2,
    name: "foundation: вход, люди, Журнал, Ключи (тикет 23)",
    sql: `
      ALTER TABLE people ADD COLUMN login TEXT;
      ALTER TABLE people ADD COLUMN password_hash TEXT;
      ALTER TABLE people ADD COLUMN password_changed_at TEXT;
      ALTER TABLE people ADD COLUMN last_login_at TEXT;
      ALTER TABLE people ADD COLUMN deleted_at TEXT;
      CREATE UNIQUE INDEX people_login ON people (login) WHERE login IS NOT NULL;

      -- Вход в панель: в базе только хеш токена из cookie. Срок скользящий, 30 дней.
      CREATE TABLE sessions (
        id            INTEGER PRIMARY KEY,
        person_id     INTEGER NOT NULL REFERENCES people (id),
        token_hash    TEXT NOT NULL UNIQUE,
        created_at    TEXT NOT NULL,
        last_seen_at  TEXT NOT NULL,
        expires_at    TEXT NOT NULL,
        user_agent    TEXT NOT NULL DEFAULT '',
        ip            TEXT NOT NULL DEFAULT '',
        ended_at      TEXT
      );
      CREATE INDEX sessions_person ON sessions (person_id);

      -- Вход Админа ждёт код из Telegram (6 цифр, 5 мин).
      CREATE TABLE login_challenges (
        id          INTEGER PRIMARY KEY,
        token_hash  TEXT NOT NULL UNIQUE,
        person_id   INTEGER NOT NULL REFERENCES people (id),
        code_hash   TEXT NOT NULL,
        attempts    INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL,
        expires_at  TEXT NOT NULL,
        used_at     TEXT
      );

      -- Неверные пароли подряд по логину; 5 — логин закрыт на 15 мин.
      CREATE TABLE login_failures (
        login         TEXT PRIMARY KEY,
        count         INTEGER NOT NULL,
        last_at       TEXT NOT NULL,
        locked_until  TEXT
      );

      -- Одноразовые ссылки: Приглашение, «Создать вход в панель», сброс пароля, привязка Telegram.
      CREATE TABLE link_tokens (
        id          INTEGER PRIMARY KEY,
        token_hash  TEXT NOT NULL UNIQUE,
        kind        TEXT NOT NULL CHECK (kind IN ('invite', 'create_login', 'reset', 'bind_telegram')),
        person_id   INTEGER REFERENCES people (id),
        role        TEXT CHECK (role IN ('admin', 'operator')),
        created_by  INTEGER REFERENCES people (id),
        created_at  TEXT NOT NULL,
        expires_at  TEXT NOT NULL,
        used_at     TEXT
      );

      -- Журнал действий: видят только Админы, хранится 1 год.
      CREATE TABLE audit_log (
        id          INTEGER PRIMARY KEY,
        at          TEXT NOT NULL,
        actor_id    INTEGER,
        actor_name  TEXT NOT NULL,
        action      TEXT NOT NULL,
        summary     TEXT NOT NULL,
        ip          TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX audit_log_at ON audit_log (at);

      -- Уведомления (полностью — Часть 8). Пока: логин закрыт после 5 неверных паролей.
      CREATE TABLE notifications (
        id          INTEGER PRIMARY KEY,
        person_id   INTEGER NOT NULL REFERENCES people (id),
        kind        TEXT NOT NULL,
        title       TEXT NOT NULL,
        body        TEXT NOT NULL DEFAULT '',
        created_at  TEXT NOT NULL,
        read_at     TEXT
      );

      -- Экран «Ключи»: сами значения только в .env, здесь — когда заданы и чем кончилась проверка.
      CREATE TABLE secrets_meta (
        name              TEXT PRIMARY KEY,
        set_at            TEXT,
        set_by            TEXT,
        check_at          TEXT,
        check_ok          INTEGER,
        check_message     TEXT
      );
    `,
  },
  {
    id: 3,
    name: "мониторинг сервера (тикет 24)",
    sql: `
      -- Последний результат каждой проверки; since — с какого момента это состояние.
      CREATE TABLE monitor_checks (
        id          TEXT PRIMARY KEY,
        label       TEXT NOT NULL,
        ok          INTEGER NOT NULL,
        detail      TEXT NOT NULL DEFAULT '',
        since       TEXT NOT NULL,
        checked_at  TEXT NOT NULL
      );
    `,
  },
  {
    id: 4,
    name: "настройки (тикет 26)",
    sql: `
      -- Разделы Настроек: platforms, report, ideas, models, storage. value — JSON; чего нет — значение по умолчанию.
      CREATE TABLE settings (
        key         TEXT PRIMARY KEY,
        value       TEXT NOT NULL,
        updated_at  TEXT NOT NULL,
        updated_by  TEXT NOT NULL DEFAULT ''
      );
      -- «Мои уведомления»: какие события дублировать в Telegram (JSON {событие: да/нет}); NULL — по умолчанию.
      ALTER TABLE people ADD COLUMN notify_telegram TEXT;
    `,
  },
];
