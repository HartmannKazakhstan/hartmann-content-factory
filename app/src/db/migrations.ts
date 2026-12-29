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
  {
    id: 5,
    name: "приём Видео (тикет 27)",
    sql: `
      -- Видео: файл (версии — video_files), комментарий и выбор Оператора. Статусы — src/domain/video.ts.
      CREATE TABLE videos (
        id              INTEGER PRIMARY KEY,
        author_id       INTEGER NOT NULL REFERENCES people (id),
        status          TEXT NOT NULL,
        status_at       TEXT NOT NULL,
        title           TEXT NOT NULL,
        comment         TEXT NOT NULL DEFAULT '',
        platforms       TEXT NOT NULL DEFAULT '[]',   -- JSON: выбранные Площадки
        time_kind       TEXT CHECK (time_kind IN ('now', 'next_slot', 'exact')),
        time_at         TEXT,                         -- для time_kind = 'exact'
        language        TEXT,                         -- NULL — язык из настроек Площадки
        source          TEXT NOT NULL CHECK (source IN ('bot', 'panel')),
        choice_step     TEXT,                         -- бот: platforms / time / date; NULL — выбор закончен
        choice_done_at  TEXT,
        reminded_at     TEXT,                         -- напоминание о незаконченном выборе (одно)
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );
      CREATE INDEX videos_author ON videos (author_id);
      CREATE INDEX videos_status ON videos (status, status_at);

      -- Файлы Видео: последняя версия — текущая, прежние — история (тикет 09, п. 4).
      CREATE TABLE video_files (
        id                INTEGER PRIMARY KEY,
        video_id          INTEGER NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
        version           INTEGER NOT NULL,
        path              TEXT NOT NULL,
        original_name     TEXT NOT NULL,
        size              INTEGER NOT NULL,
        container         TEXT NOT NULL DEFAULT '',
        video_codec       TEXT NOT NULL DEFAULT '',
        width             INTEGER,
        height            INTEGER,
        duration_sec      REAL,
        telegram_file_id  TEXT,                       -- для отправки в Telegram-канал без повторной загрузки
        source            TEXT NOT NULL CHECK (source IN ('bot', 'panel')),
        added_by          INTEGER REFERENCES people (id),
        created_at        TEXT NOT NULL,
        UNIQUE (video_id, version)
      );

      -- Загрузки из панели по tus (тикет 20): чья, какой файл, докачана ли. Недокачанные живут 24 ч.
      CREATE TABLE uploads (
        id           TEXT PRIMARY KEY,
        person_id    INTEGER NOT NULL REFERENCES people (id),
        file_name    TEXT NOT NULL,
        size         INTEGER NOT NULL,
        created_at   TEXT NOT NULL,
        finished_at  TEXT,
        probe        TEXT                             -- JSON ProbeInfo после проверки ffprobe
      );
      CREATE INDEX uploads_person ON uploads (person_id);

      -- Сообщения бота о Видео: ответом на любое из них можно прислать новый файл (замена).
      CREATE TABLE bot_messages (
        chat_id     INTEGER NOT NULL,
        message_id  INTEGER NOT NULL,
        video_id    INTEGER NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
        PRIMARY KEY (chat_id, message_id)
      );
    `,
  },
  {
    id: 6,
    name: "тексты публикации (тикет 28)",
    sql: `
      -- Расшифровка звука: для какой версии файла, какой язык услышан (коды ISO через запятую).
      ALTER TABLE videos ADD COLUMN transcript TEXT;
      ALTER TABLE videos ADD COLUMN transcript_version INTEGER;
      ALTER TABLE videos ADD COLUMN transcript_langs TEXT NOT NULL DEFAULT '';
      -- «Ошибка текстов»: что случилось (для карточки и Уведомления).
      ALTER TABLE videos ADD COLUMN texts_error TEXT;

      -- Тексты публикации: по одному на Видео и Площадку. Пост = body + signature + hashtags.
      CREATE TABLE video_texts (
        video_id    INTEGER NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
        platform    TEXT NOT NULL,
        language    TEXT NOT NULL,                   -- ru / kz / both
        title       TEXT NOT NULL DEFAULT '',        -- заголовок (YouTube)
        body        TEXT NOT NULL,
        signature   TEXT NOT NULL DEFAULT '',
        hashtags    TEXT NOT NULL DEFAULT '[]',      -- JSON: постоянные + от ИИ
        model       TEXT NOT NULL DEFAULT '',        -- кем написан; '' — поправлен вручную
        edited_by   TEXT,                            -- имя, если правили руками
        updated_at  TEXT NOT NULL,
        PRIMARY KEY (video_id, platform)
      );

      -- Очередь работника: написать тексты (platform NULL — для всех выбранных Площадок) или одну Площадку.
      CREATE TABLE text_jobs (
        id            INTEGER PRIMARY KEY,
        video_id      INTEGER NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
        platform      TEXT,
        rewrite       INTEGER NOT NULL DEFAULT 0,     -- «Переписать ИИ»: другой вариант
        requested_by  INTEGER REFERENCES people (id),
        created_at    TEXT NOT NULL,
        started_at    TEXT,
        done_at       TEXT,
        error         TEXT
      );
      CREATE INDEX text_jobs_open ON text_jobs (done_at, id);
    `,
  },
  {
    id: 7,
    name: "Одобрение (тикет 29)",
    sql: `
      -- Момент Одобрения и кто одобрил: от него считаются «Сейчас» и Слоты (Видео без Одобрения — NULL).
      ALTER TABLE videos ADD COLUMN approved_at TEXT;
      ALTER TABLE videos ADD COLUMN approved_by INTEGER REFERENCES people (id);

      -- История решений по Видео: Одобрено, На Доработку, Отклонено, Отозвано, снова на Одобрение, правка предложения.
      CREATE TABLE video_decisions (
        id            INTEGER PRIMARY KEY,
        video_id      INTEGER NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
        kind          TEXT NOT NULL CHECK (kind IN ('approved', 'rework', 'rejected', 'withdrawn', 'resubmitted', 'proposal')),
        comment       TEXT NOT NULL DEFAULT '',
        person_id     INTEGER REFERENCES people (id),
        file_version  INTEGER,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX video_decisions_video ON video_decisions (video_id, id);
    `,
  },
  {
    id: 8,
    name: "Площадки и Публикации (тикет 30)",
    sql: `
      -- Подключение Площадки: чей аккаунт, до какого срока доступ. Токены — только в .env (их пишет сервис).
      -- ID Площадок — всегда строки (у Meta они больше 2^53).
      CREATE TABLE platform_connections (
        platform        TEXT PRIMARY KEY,
        status          TEXT NOT NULL CHECK (status IN ('connected', 'expired', 'disconnected')),
        account         TEXT NOT NULL DEFAULT '',      -- как показать: @hartmann.kz, название канала
        account_id      TEXT NOT NULL DEFAULT '',      -- id канала / Страницы / Instagram / чата / канала Buffer
        extra           TEXT NOT NULL DEFAULT '{}',    -- JSON без секретов (например, id Страницы для Instagram)
        expires_at      TEXT,                          -- срок доступа; NULL — бессрочный
        renewed_at      TEXT,
        warned_for      TEXT,                          -- для какого expires_at уже предупредили «истекает»
        connected_at    TEXT,
        connected_by    TEXT NOT NULL DEFAULT '',
        problem         TEXT,                          -- почему истёк / что не так
        updated_at      TEXT NOT NULL
      );

      -- Вход в аккаунт Площадки (OAuth): одноразовый state, 15 мин, только тот же Админ.
      CREATE TABLE oauth_states (
        state_hash  TEXT PRIMARY KEY,
        provider    TEXT NOT NULL,
        person_id   INTEGER NOT NULL REFERENCES people (id),
        created_at  TEXT NOT NULL,
        expires_at  TEXT NOT NULL,
        used_at     TEXT
      );

      -- Публикация: Видео на одной Площадке. Статусы — src/domain/publication.ts.
      CREATE TABLE publications (
        id               INTEGER PRIMARY KEY,
        video_id         INTEGER NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
        platform         TEXT NOT NULL,
        status           TEXT NOT NULL,
        scheduled_at     TEXT NOT NULL,                -- время выхода (Слот, точное или «сейчас»)
        next_attempt_at  TEXT,                         -- когда работнику браться (повтор, проверка)
        attempts         INTEGER NOT NULL DEFAULT 0,   -- неудачные попытки подряд
        started_at       TEXT,                         -- работник взял (защита от двойной загрузки)
        external_id      TEXT,                         -- id поста на Площадке
        url              TEXT,
        published_at     TEXT,
        error            TEXT,
        file_version     INTEGER,
        text_updated_at  TEXT,                         -- текст вышедшей Публикации обновлён на Площадке
        cancelled_by     INTEGER REFERENCES people (id),
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL,
        UNIQUE (video_id, platform)
      );
      CREATE INDEX publications_due ON publications (status, next_attempt_at);
    `,
  },
  {
    id: 9,
    name: "Уведомления (тикет 32)",
    sql: `
      -- О чём Уведомление (для кнопок действий и «Нужно действие») и ушло ли оно в Telegram.
      ALTER TABLE notifications ADD COLUMN video_id INTEGER;
      ALTER TABLE notifications ADD COLUMN publication_id INTEGER;
      ALTER TABLE notifications ADD COLUMN ref TEXT;               -- Площадка или проверка мониторинга
      ALTER TABLE notifications ADD COLUMN telegram_at TEXT;       -- когда отправлено в Telegram
      CREATE INDEX notifications_person ON notifications (person_id, id);
    `,
  },
  {
    id: 10,
    name: "Резервные копии и хранение (тикет 33)",
    sql: `
      -- Резервная копия: база + .env, зашифрованы age открытым ключом. 7 на сервере, 30 в Telegram.
      CREATE TABLE backups (
        id             INTEGER PRIMARY KEY,
        kind           TEXT NOT NULL CHECK (kind IN ('night', 'manual')),
        status         TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error')),
        started_at     TEXT NOT NULL,
        finished_at    TEXT,
        file           TEXT,                          -- имя файла в backups/copies
        size           INTEGER,
        sha256         TEXT,                          -- для ежемесячной проверки
        schema         INTEGER,
        error          TEXT,
        created_by     INTEGER REFERENCES people (id),
        tg_chat_id     INTEGER,
        tg_message_id  INTEGER,
        tg_sent_at     TEXT,
        tg_error       TEXT,
        tg_deleted_at  TEXT,                          -- сообщение убрано из Telegram (копий больше 30)
        removed_at     TEXT                           -- файл убран с сервера (копий больше 7)
      );
      CREATE INDEX backups_started ON backups (started_at);

      -- Ежемесячная проверка: последняя копия цела.
      CREATE TABLE backup_checks (
        id          INTEGER PRIMARY KEY,
        checked_at  TEXT NOT NULL,
        backup_id   INTEGER,
        ok          INTEGER NOT NULL,
        detail      TEXT NOT NULL
      );

      -- Файл версии удалён по сроку хранения; запись, тексты, ссылки и кадр превью остаются.
      ALTER TABLE video_files ADD COLUMN deleted_at TEXT;
    `,
  },
  {
    id: 11,
    name: "Заметки, Сценарии, расходы Claude (тикет 46)",
    sql: `
      -- Заметка: будущее событие компании. event_date — день по Астане (ГГГГ-ММ-ДД). Видят все, правит автор или Админ.
      CREATE TABLE notes (
        id               INTEGER PRIMARY KEY,
        author_id        INTEGER NOT NULL REFERENCES people (id),
        text             TEXT NOT NULL,
        event_date       TEXT NOT NULL,
        language         TEXT NOT NULL DEFAULT 'ru' CHECK (language IN ('ru', 'kz')),
        remind_days      INTEGER NOT NULL DEFAULT 5,
        source           TEXT NOT NULL CHECK (source IN ('bot', 'panel')),
        voice            INTEGER NOT NULL DEFAULT 0,       -- надиктована голосом
        scenarios_stale  INTEGER NOT NULL DEFAULT 0,       -- текст или дата изменились после Сценариев
        soon_sent_for    TEXT,                             -- «Пора снимать» отправлено для «дата:срок»
        today_sent_for   TEXT,                             -- «в день события» отправлено для даты
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL
      );
      CREATE INDEX notes_event ON notes (event_date);

      -- Разобранная ботом Заметка до «Сохранить»: живёт, пока человек не нажал кнопку.
      CREATE TABLE note_drafts (
        id             INTEGER PRIMARY KEY,
        person_id      INTEGER NOT NULL REFERENCES people (id) ON DELETE CASCADE,
        text           TEXT NOT NULL,
        event_date     TEXT,
        language       TEXT NOT NULL DEFAULT 'ru',
        voice          INTEGER NOT NULL DEFAULT 0,
        awaiting_date  INTEGER NOT NULL DEFAULT 0,          -- ждём дату текстом («Изменить дату»)
        chat_id        INTEGER NOT NULL,
        message_id     INTEGER,
        created_at     TEXT NOT NULL
      );

      -- Сценарий: идея ролика от ИИ. Источник — Заметка (тикет 46), позже Подборка и Наш хит (тикеты 41, 47).
      CREATE TABLE scenarios (
        id            INTEGER PRIMARY KEY,
        source        TEXT NOT NULL CHECK (source IN ('note', 'digest', 'hit')),
        note_id       INTEGER REFERENCES notes (id) ON DELETE CASCADE,
        title         TEXT NOT NULL,
        hook          TEXT NOT NULL,
        shots         TEXT NOT NULL DEFAULT '[]',           -- JSON: план кадров
        voiceover     TEXT NOT NULL DEFAULT '',
        duration_sec  INTEGER NOT NULL DEFAULT 30,
        platforms     TEXT NOT NULL DEFAULT '[]',           -- JSON
        status        TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'work', 'done', 'rejected')),
        model         TEXT NOT NULL,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      CREATE INDEX scenarios_note ON scenarios (note_id);

      -- Очередь работника: написать 3 Сценария к Заметке (replace — «Переписать»: новые вместо «Новых»).
      CREATE TABLE scenario_jobs (
        id            INTEGER PRIMARY KEY,
        note_id       INTEGER NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
        replace_new   INTEGER NOT NULL DEFAULT 0,
        requested_by  INTEGER REFERENCES people (id),
        created_at    TEXT NOT NULL,
        started_at    TEXT,
        done_at       TEXT,
        error         TEXT
      );

      -- Видео к Заметке: текст Заметки — подсказка Текстам публикации.
      ALTER TABLE videos ADD COLUMN note_id INTEGER REFERENCES notes (id) ON DELETE SET NULL;

      -- Расходы Claude: каждый запрос (Потолок расходов, по умолчанию $30 в месяц).
      CREATE TABLE ai_usage (
        id             INTEGER PRIMARY KEY,
        at             TEXT NOT NULL,
        task           TEXT NOT NULL,
        model          TEXT NOT NULL,
        wanted_model   TEXT NOT NULL,                     -- что было выбрано (на 100 % — Sonnet вместо него)
        input_tokens   INTEGER NOT NULL DEFAULT 0,
        output_tokens  INTEGER NOT NULL DEFAULT 0,
        cost_usd       REAL NOT NULL DEFAULT 0
      );
      CREATE INDEX ai_usage_at ON ai_usage (at);
      -- Уведомления о Потолке: одно на 80 % и одно на 100 % в месяц.
      CREATE TABLE ai_cap_alerts (
        month  TEXT NOT NULL,
        level  INTEGER NOT NULL,
        at     TEXT NOT NULL,
        PRIMARY KEY (month, level)
      );

      -- Модель Текстов на работающем сервере не меняется сама (умолчание стало Claude): только Админ в «Модели ИИ».
      INSERT INTO settings (key, value, updated_at, updated_by)
        SELECT 'models', '{"texts":"gpt-6-luna"}', datetime('now'), 'обновление (тикет 46)'
        WHERE EXISTS (SELECT 1 FROM people) AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'models');
    `,
  },
  {
    id: 12,
    name: "снимки цифр аналитики (тикет 36)",
    sql: `
      -- Хранятся бессрочно. NULL — Площадка цифру не отдала (не ноль). taken_on — день снимка по Астане.
      -- Подписчики сейчас: один снимок на Площадку в день; чистый прирост Threads и TikTok — разница снимков.
      CREATE TABLE stat_followers (
        platform   TEXT NOT NULL,
        taken_on   TEXT NOT NULL,
        followers  INTEGER NOT NULL,
        taken_at   TEXT NOT NULL,
        PRIMARY KEY (platform, taken_on)
      );
      -- Цифры аккаунта за сутки. day — сутки Площадки (время Лос-Анджелеса); перечитываются, пока досчитываются.
      CREATE TABLE stat_days (
        platform          TEXT NOT NULL,
        day               TEXT NOT NULL,
        gained            INTEGER,
        lost              INTEGER,
        views             INTEGER,
        reach             INTEGER,
        likes             INTEGER,
        comments          INTEGER,
        shares            INTEGER,
        saves             INTEGER,
        engagement        INTEGER,
        avg_watch_sec     REAL,
        avg_watch_pct     REAL,
        updated_at        TEXT NOT NULL,
        PRIMARY KEY (platform, day)
      );
      -- Цифры Публикации с её выхода на момент снимка (накопленные). Без связи с publications: снимки переживают всё.
      CREATE TABLE stat_posts (
        publication_id    INTEGER NOT NULL,
        taken_on          TEXT NOT NULL,
        platform          TEXT NOT NULL,
        external_id       TEXT NOT NULL,
        views             INTEGER,
        reach             INTEGER,
        likes             INTEGER,
        comments          INTEGER,
        shares            INTEGER,
        saves             INTEGER,
        engagement        INTEGER,
        avg_watch_sec     REAL,
        avg_watch_pct     REAL,
        source_updated_at TEXT,              -- когда цифры обновил Buffer; NULL — Площадка не говорит
        taken_at          TEXT NOT NULL,
        PRIMARY KEY (publication_id, taken_on)
      );
      -- Сводка роликов, вышедших за последние days дней (TikTok: дневного ряда по аккаунту Buffer не даёт).
      CREATE TABLE stat_periods (
        platform          TEXT NOT NULL,
        taken_on          TEXT NOT NULL,
        days              INTEGER NOT NULL,
        posts             INTEGER,
        views             INTEGER,
        reach             INTEGER,
        likes             INTEGER,
        comments          INTEGER,
        shares            INTEGER,
        saves             INTEGER,
        engagement        INTEGER,
        avg_watch_sec     REAL,
        avg_watch_pct     REAL,
        taken_at          TEXT NOT NULL,
        PRIMARY KEY (platform, taken_on)
      );
      -- Как прошла ночь по каждой Площадке.
      CREATE TABLE stat_runs (
        platform     TEXT NOT NULL,
        taken_on     TEXT NOT NULL,
        status       TEXT NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'error')),
        attempts     INTEGER NOT NULL DEFAULT 1,
        started_at   TEXT NOT NULL,
        finished_at  TEXT,
        error        TEXT,
        PRIMARY KEY (platform, taken_on)
      );
    `,
  },
  {
    id: 13,
    name: "Отчёты аналитики (тикет 37)",
    sql: `
      -- Выпуски Отчётов, хранятся бессрочно. data — JSON ReportData; complete = 0 — часть цифр ещё не пришла,
      -- выпуск пересчитывается после каждого ночного сбора.
      CREATE TABLE reports (
        id           INTEGER PRIMARY KEY,
        kind         TEXT NOT NULL CHECK (kind IN ('daily', 'weekly', 'monthly')),
        period_from  TEXT NOT NULL,
        period_to    TEXT NOT NULL,
        issued_at    TEXT NOT NULL,
        complete     INTEGER NOT NULL DEFAULT 0,
        data         TEXT NOT NULL,
        updated_at   TEXT NOT NULL,
        UNIQUE (kind, period_from)
      );
      -- Разбор ИИ: один на Публикацию, общий для дневного, недельного и месячного Отчётов (второй раз не платим).
      -- reasons NULL — ещё не получился, error — почему. Без связи с publications: как и снимки, переживает всё.
      CREATE TABLE post_reviews (
        publication_id  INTEGER PRIMARY KEY,
        reasons         TEXT,                 -- JSON: 2–3 причины
        advice          TEXT,
        model           TEXT,
        attempts        INTEGER NOT NULL DEFAULT 0,
        error           TEXT,
        updated_at      TEXT NOT NULL
      );
    `,
  },
  {
    id: 14,
    name: "Наши хиты (тикет 47)",
    sql: `
      -- Повод для Сценариев: Видео залетело (viral, один раз на Видео) или лучшее за неделю (weekly, один раз на неделю).
      -- Цифры — как в Отчёте, который его нашёл: по одной, лучшей Публикации этого Видео.
      CREATE TABLE hits (
        id              INTEGER PRIMARY KEY,
        kind            TEXT NOT NULL CHECK (kind IN ('viral', 'weekly')),
        video_id        INTEGER NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
        period_from     TEXT NOT NULL,            -- начало периода Отчёта; у weekly — понедельник недели
        period_to       TEXT NOT NULL,
        publication_id  INTEGER NOT NULL,
        platform        TEXT NOT NULL,
        views_day2      INTEGER,
        ratio           REAL,                     -- к медиане; NULL — сравнивать ещё не с чем
        sample          INTEGER NOT NULL,
        factor          REAL NOT NULL,            -- порог на день Отчёта
        viral           INTEGER NOT NULL,         -- эта Публикация порог прошла
        created_at      TEXT NOT NULL
      );
      CREATE UNIQUE INDEX hits_once_video ON hits (video_id) WHERE kind = 'viral';
      CREATE UNIQUE INDEX hits_once_week ON hits (period_from) WHERE kind = 'weekly';
      CREATE INDEX hits_video ON hits (video_id);

      ALTER TABLE scenarios ADD COLUMN hit_id INTEGER REFERENCES hits (id) ON DELETE CASCADE;
      CREATE INDEX scenarios_hit ON scenarios (hit_id);

      -- Очередь работника. requested_by NULL — поставил сам Отчёт: при сбое повтор позже (run_after), до 3 попыток.
      CREATE TABLE hit_jobs (
        id            INTEGER PRIMARY KEY,
        hit_id        INTEGER NOT NULL REFERENCES hits (id) ON DELETE CASCADE,
        want          INTEGER NOT NULL,
        requested_by  INTEGER REFERENCES people (id),
        attempts      INTEGER NOT NULL DEFAULT 0,
        run_after     TEXT,
        created_at    TEXT NOT NULL,
        started_at    TEXT,
        done_at       TEXT,
        error         TEXT
      );
      CREATE INDEX hit_jobs_hit ON hit_jobs (hit_id);
    `,
  },
  {
    id: 15,
    name: "Подборка идей: выпуски и ролики (тикет 40)",
    sql: `
      -- Выпуск Подборки: задача работнику и её итог. sources — JSON SourceReport[] (как собралась каждая Площадка),
      -- topics — JSON [{id, name}] включённых Тем: Тема без роликов в выпуске — «свежих хитов нет».
      CREATE TABLE digests (
        id               INTEGER PRIMARY KEY,
        status           TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'collected', 'failed')),
        requested_by     INTEGER REFERENCES people (id),   -- NULL — по расписанию (тикет 41)
        created_at       TEXT NOT NULL,
        started_at       TEXT,
        finished_at      TEXT,
        sources          TEXT NOT NULL DEFAULT '[]',
        topics           TEXT NOT NULL DEFAULT '[]',
        apify_usd        REAL,                             -- списано за выпуск; NULL — Apify ещё не посчитал
        credit_used_usd  REAL,                             -- расход и предел кредита Apify за месяц
        credit_max_usd   REAL,
        error            TEXT
      );
      -- Чужие ролики выпуска. Сами видео и звук не хранятся. UNIQUE — ролик показываем один раз.
      CREATE TABLE digest_videos (
        id               INTEGER PRIMARY KEY,
        digest_id        INTEGER NOT NULL REFERENCES digests (id) ON DELETE CASCADE,
        position         INTEGER NOT NULL,
        source           TEXT NOT NULL CHECK (source IN ('tiktok', 'instagram', 'youtube')),
        external_id      TEXT NOT NULL,
        url              TEXT NOT NULL,
        topic_id         TEXT NOT NULL,
        topic            TEXT NOT NULL,
        query            TEXT NOT NULL,                     -- слово или #хештег, по которому нашёлся
        caption          TEXT NOT NULL,
        hashtags         TEXT NOT NULL DEFAULT '[]',
        author           TEXT NOT NULL,
        views            INTEGER NOT NULL,
        views_per_day    INTEGER NOT NULL,
        likes            INTEGER,
        comments         INTEGER,
        shares           INTEGER,
        duration_sec     REAL NOT NULL,
        published_at     TEXT NOT NULL,
        cover_url        TEXT,                              -- временная ссылка сборщика
        transcript       TEXT,                              -- NULL — без расшифровки, почему — transcript_note
        transcript_from  TEXT CHECK (transcript_from IN ('subtitles', 'audio')),
        transcript_note  TEXT,
        UNIQUE (source, external_id)
      );
      CREATE INDEX digest_videos_digest ON digest_videos (digest_id, position);
    `,
  },
  {
    id: 16,
    name: "Подборка идей: разбор, Сценарии, сводка (тикет 41)",
    sql: `
      -- Номер выпуска в круге запросов. Раньше считали строки, но старые выпуски через год удаляются.
      ALTER TABLE digests ADD COLUMN turn INTEGER;
      UPDATE digests SET turn = (SELECT COUNT(*) FROM digests d WHERE d.status = 'collected' AND d.id < digests.id) WHERE status = 'collected';
      ALTER TABLE digests ADD COLUMN summary_at TEXT;             -- сводка Админам отправлена

      ALTER TABLE digest_videos ADD COLUMN reasons TEXT;          -- JSON: 2-3 причины «почему выстрелил»; NULL — разбора нет
      ALTER TABLE digest_videos ADD COLUMN review_model TEXT;

      -- Выпуск удаляется через год, идеи «В работе» и «Снято» остаются: поэтому SET NULL и ролики в based_on копией.
      ALTER TABLE scenarios ADD COLUMN digest_id INTEGER REFERENCES digests (id) ON DELETE SET NULL;
      ALTER TABLE scenarios ADD COLUMN based_on TEXT NOT NULL DEFAULT '[]';   -- JSON [{id, source, url, title}]
      CREATE INDEX scenarios_digest ON scenarios (digest_id);

      -- Очередь работника: issue — разбор выпуска и сводка (сбой — повтор позже, до 3 попыток), more — «Ещё идеи».
      -- Для выпусков, собранных раньше, задач не ставим: каждая стоит денег.
      CREATE TABLE digest_jobs (
        id          INTEGER PRIMARY KEY,
        digest_id   INTEGER NOT NULL REFERENCES digests (id) ON DELETE CASCADE,
        kind        TEXT NOT NULL CHECK (kind IN ('issue', 'more')),
        attempts    INTEGER NOT NULL DEFAULT 0,
        run_after   TEXT,
        created_at  TEXT NOT NULL,
        started_at  TEXT,
        done_at     TEXT,
        error       TEXT
      );
      CREATE INDEX digest_jobs_digest ON digest_jobs (digest_id);
    `,
  },
  {
    id: 17,
    name: "Подборка идей: проверка темы (тикет 41, доработка)",
    sql: `
      ALTER TABLE digests ADD COLUMN dropped TEXT NOT NULL DEFAULT '[]';   -- JSON DroppedVideo[]: что отсеяно как не по теме и почему
      ALTER TABLE digests ADD COLUMN topic_error TEXT;                     -- проверка темы не прошла: выпуск вышел без неё
    `,
  },
  {
    id: 18,
    name: "Версия файла у текстов и задач ИИ (тикет 51)",
    sql: `
      ALTER TABLE text_jobs ADD COLUMN file_version INTEGER;        -- по какой версии файла работает задача
      ALTER TABLE video_texts ADD COLUMN file_version INTEGER;      -- по какой версии написан текст; NULL — до этой миграции
      ALTER TABLE video_texts ADD COLUMN accepted_version INTEGER;  -- для какой версии человек оставил прежний текст
    `,
  },
];
