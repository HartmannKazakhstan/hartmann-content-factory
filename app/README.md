# Контент-завод — код сервиса

Одна программа на TypeScript (Node 22). Из неё собираются две службы сервера (тикет 16):

| Файл | Служба | Что делает |
|---|---|---|
| `dist/web.js` | `content-web` | панель (Fastify API + React-статика из `dist/public`), позже — бот |
| `dist/worker.js` | `content-worker` | планировщик, загрузки на Площадки, ИИ |

База — SQLite через встроенный `node:sqlite` (без нативных модулей), миграции в `src/db/migrations.ts`
применяются сами при запуске. Сборка — `esbuild` в один файл на службу, `node_modules` на сервере не нужны.

## Запустить локально

Нужен Node 22.13+ (или 24), для загрузки Видео и расшифровки ещё ffmpeg в PATH (`winget install Gyan.FFmpeg`).

```powershell
cd app
npm install
npm test            # автотесты (внешние API — заглушки, наружу ничего не уходит)
```

Запуск с заглушками Telegram, ИИ и Площадок: ключи не нужны, наружу ничего не уходит. Три окна PowerShell в папке `app`,
в первых двух сначала переменные:

```powershell
$env:TELEGRAM_FAKE="1"; $env:AI_FAKE="1"; $env:PLATFORMS_FAKE="1"; $env:PUBLIC_URL="http://localhost:5173"
```

```powershell
npm run dev:web     # окно 1: API на http://127.0.0.1:3100, база в ../data/content-factory.db
npm run dev:worker  # окно 2: работник — без него тексты не пишутся и Публикации не выходят
npm run dev:panel   # окно 3: панель на http://localhost:5173 (запросы /api идут на dev:web)
```

Откройте http://localhost:5173: код установки лежит в `../data/setup-code.txt`. Сообщения бота (код входа, ссылки) видны
на http://localhost:5173/dev/telegram, там же можно написать боту от имени любого человека.

`dev:web` и `dev:worker` запускает сам Node без сборки: он только убирает типы. Поэтому `enum`, `namespace` и
`constructor(private x)` в коде не используем, за этим следит `erasableSyntaxOnly` в `tsconfig.json`.

Проверки в браузере (`e2e/`, тикет 51): `npm run build`, затем `npm run test:e2e`. Нужен установленный Chrome (или
`$env:E2E_BROWSER="msedge"`); Telegram и ИИ — заглушки.

Проверить сборку как на сервере: `npm run build`, затем `npm run start:web` — панель и API на http://127.0.0.1:3100.

Настройки через окружение: `PORT` (3100), `HOST` (127.0.0.1), `DATABASE_PATH` (`../data/content-factory.db`), `PUBLIC_DIR`,
`ENV_FILE` (`../.env` — сюда экран «Ключи» пишет ключи), `BACKUPS_DIR` (`../backups`, копии `.env` — в `env/`),
`PUBLIC_URL` (адрес панели для ссылок бота, на сервере `https://content.mydash.asia`), `TELEGRAM_BOT_API_URL`
(по умолчанию облачный Bot API; локальный — `http://127.0.0.1:8081`), `BOT_API_RESTART_CMD` (команда перезапуска
`telegram-bot-api` после записи `TELEGRAM_API_ID`/`TELEGRAM_API_HASH`), `BOT_API_LOCAL_URL` (`http://127.0.0.1:8081`, для
мониторинга), `MONITOR`, `CONTACT_EMAIL` — см. «Сервер» ниже.

### Сервер (тикет 24)

- nginx: `deploy/server/nginx-content-factory.conf` → `/etc/nginx/sites-available/content-factory`. Статика `/assets/`
  отдаётся прямо из `app/dist/public`, `/api/uploads` — без буфера, до 2100 МБ, остальное — прокси на 127.0.0.1:3100.
- Перезапуск Bot API из панели: правило polkit `deploy/server/polkit-content-factory.rules` →
  `/etc/polkit-1/rules.d/50-content-factory.rules` и `BOT_API_RESTART_CMD=systemctl --no-ask-password restart telegram-bot-api`
  (sudo не годится: у служб `NoNewPrivileges=yes`).
- Переход бота на локальный Bot API: после запуска `telegram-bot-api` один раз вызвать `logOut` у облачного,
  записать `TELEGRAM_BOT_API_URL=http://127.0.0.1:8081` и перезапустить `content-web`/`content-worker`.
- Мониторинг (только на Linux, `MONITOR=0` — выключить): работник раз в 5 мин проверяет `content-web` (+ `/api/health`),
  `telegram-bot-api` (когда заданы api_id/api_hash), Redis (PING), nginx, память (свободно ≥ 150 МБ, swap ≤ 1 ГБ) и диск
  (≥ порога из Настроек → «Хранение и копии», по умолчанию 3 ГБ, и ≥ 10%); веб раз в минуту проверяет работника. Сбой подтверждается повтором через 30 с; Уведомление Админам
  (панель + Telegram) — при сбое и при восстановлении. В панели — блок «Сервер» на главной у Админа.
- `/privacy` и `/terms` — `src/legal.ts`; `CONTACT_EMAIL` — почта для вопросов на этих страницах (необязательно).
- Восстановление из копии — `deploy/RESTORE.md`.

### Проверка на ПК без настоящего Telegram

`TELEGRAM_FAKE=1` — бот-заглушка: наружу ничего не уходит, сообщения бота видны на странице `/dev/telegram`,
там же можно «открыть ссылку бота» от имени любого человека. На сервере эту переменную не ставить.

`AI_FAKE=1` — заглушка ИИ (тикет 28): работник пишет тексты по шаблону, без запросов к OpenAI и Claude.
Звук всё равно вытаскивается настоящим ffmpeg (`FFMPEG`, по умолчанию `ffmpeg` из PATH). На сервере не ставить.

### Тексты публикации (тикет 28)

Работник (`dist/worker.js`) раз в 3 с берёт задачи из таблицы `text_jobs`: звук из Видео — ffmpeg (mp3 моно,
до 25 МБ), расшифровка — всегда OpenAI (`gpt-transcribe`, подсказка языков ru и kk), тексты — модель из
Настроек → «Модели ИИ»: OpenAI (Responses API со строгой JSON-схемой) или Claude (`@anthropic-ai/sdk`,
`messages.parse` со схемой). Постоянные хештеги и подпись Площадки добавляются без ИИ. Ключи — `OPENAI_API_KEY`
и `ANTHROPIC_API_KEY` на экране «Ключи».

### Одобрение (тикет 29)

Экран `/approval` (только Админ): очередь Видео «Ждёт Одобрения» и шаги «Видео и время» → Площадки → «Решение».
Админ меняет Площадки и время (новым Площадкам ИИ пишет тексты), правит тексты, затем «Одобрить» / «На Доработку»
(комментарий обязателен) / «Отклонить». Оператору уходит сообщение бота — на сообщение о Доработке можно ответить
новым файлом, и Видео само вернётся в очередь; тексты по новому файлу переписываются только кнопкой
«Переписать тексты по новому файлу» (версии — ниже). Оператор может отозвать своё Видео до Одобрения или после правки текстов нажать
«Снова на Одобрение». История решений — таблица `video_decisions` (миграция 7), момент Одобрения — `videos.approved_at`.

### Версия файла у текстов (тикет 51)

`text_jobs.file_version` — по какой версии файла пишет задача: заменили файл, пока она шла, — ответ ИИ не сохраняется, статус
не двигается, задача начинается заново. `video_texts.file_version` — по какой версии написан текст Площадки
(`services/text-versions.ts`). Текст от другой версии молча не выходит: на Одобрении Админ видит предупреждение, а одобрить
можно только ту версию файла, которая открыта на экране; у Видео в плане выхода Публикация остаётся «Запланирована» и ждёт,
пока тексты перепишут или нажмут «Оставить прежние тексты» (`accepted_version`). У текстов до миграции 18 версии нет (NULL),
их выпуск не держим.

### Площадки и Публикации (тикет 30)

Подключение — Настройки → Площадки, только Админ. YouTube, Facebook + Instagram (один вход Meta) и Threads — вход в
аккаунт Площадки (OAuth со state на 15 мин, вернуться должен тот же Админ); адреса возврата
`PUBLIC_URL/oauth/{google,meta,threads}/callback`. Токены сервис пишет в `.env` сам: `GOOGLE_REFRESH_TOKEN`,
`META_PAGE_TOKEN` (Facebook, бессрочный), `META_USER_TOKEN` (Instagram, ~60 дней), `THREADS_TOKEN` (60 дней).
Ключи Threads — отдельная группа «Meta · Threads» (`THREADS_APP_ID`, `THREADS_APP_SECRET`). Telegram-канал — @имя канала
(бот должен быть админом с правом публикации и правки); TikTok — канал TikTok из Buffer (токен Buffer — на экране «Ключи»).
В базе (`platform_connections`, миграция 8) — только чей аккаунт и до какого срока доступ; ID Площадок — строками.

Когда Видео одобрено (или принято без Одобрения), на каждую Площадку создаётся Публикация (`publications`) со временем
выхода: «сейчас», точное или ближайший свободный Слот. Работник раз в 15 с берёт по одной Публикации на Площадку
(Площадки — параллельно): адаптер из `src/platforms/` загружает Видео. Instagram, Threads, Buffer и длинное видео
Facebook забирают файл по подписанной ссылке `PUBLIC_URL/media/<подпись>/video.mp4` (24 ч, ключ подписи —
`data/media-link.key`). Неудача — 3 автоповтора через 10 мин, затем «Ошибка» и Уведомление Админам и автору, кнопка
«Повторить». Доступ истёк — «Ждёт подключения», после переподключения Публикации выходят сами. Все вышли или отменены —
Видео «Завершено», Админам сводка. Текст вышедшей Публикации Админ правит в карточке на YouTube, Facebook и в
Telegram-канале; для Instagram, Threads и TikTok — пометка «только в приложении». Работник раз в час продлевает
доступ Threads и Instagram (за 10 дней до конца) и предупреждает за 7 дней, если продлить не вышло.

Публикации создаются только при Одобрении: Видео, одобренные раньше, сами не выходят. Пока Публикация ждёт
автоповтора, она «Запланирована» и её можно отменить. «Удалить с Площадки» (Админ) — YouTube, Facebook,
Telegram-канал, Threads (разрешение `threads_delete`, нужен повторный вход Threads); Instagram и TikTok через Buffer
удаляются только в приложении.

Лимиты размера файла (`PLATFORM_MAX_MB`): Instagram 300 МБ, Threads, Facebook и TikTok через Buffer — 1 ГБ (справка
Buffer: TikTok до 1 ГБ и 3 с–10 мин; Meta называет 2 ГБ, берём 1 ГБ с запасом). Больше — Площадка снимается с
предупреждением. Подтвердить первыми настоящими Публикациями.

`PLATFORMS_FAKE=1` — заглушка Площадок для проверки на ПК: «Подключить» без входа, Публикации «выходят» на example.test.
На сервере не ставить.

### Первый запуск (установка)

Пока нет Админа с привязанным Telegram, служба «веб» кладёт одноразовый код установки в `data/setup-code.txt`
(права 600) и пишет об этом в журнал службы. Панель ведёт на `/setup`: код установки → токен бота (если его ещё
нет в `.env`) → имя, логин и пароль первого Админа → привязка Telegram по ссылке `t.me/<бот>?start=bind_…`.
После привязки файл с кодом удаляется, дальше обычный вход: логин, пароль, код из Telegram.

## Устройство

```
src/
  web.ts, worker.ts      точки входа служб
  server.ts              Fastify: /api/health, статика панели
  config.ts              настройки из окружения
  db/                    открытие базы и миграции
  domain/                правила: статусы Видео и Публикации, права, Слоты, Режим публикации,
                         вход (пароли, блок, сроки — auth.ts), Ключи (keys.ts), Настройки (settings.ts —
                         значения по умолчанию, проверка, отличия для Журнала), «Мои уведомления» (notify.ts)
  services/              вход и люди, бот, Ключи (.env), Журнал действий, установка; notifications.ts — Уведомления: лента и Telegram по галочкам
  routes/                API панели: auth (вход, «Мои входы»), admin (люди, Ключи, Журнал), settings (Настройки,
                         «Мои уведомления»), notifications (лента Уведомлений), dev (заглушка Telegram)
  platforms/adapter.ts   адаптер Площадки и FakeAdapter для тестов
  platforms/stats.ts     чтение цифр аналитики по Площадкам (сутки, единицы, «нет данных» = null); services/stats.ts —
                         ночной сбор с 05:00 по Астане в stat_* (тикет 36)
  domain/report.ts       Отчёты (тикет 37): периоды, сравнение, медиана, сводка, запрос к ИИ; services/reports.ts —
                         расчёт за любой период (buildReport), выпуск по Настройкам, досчёт, разборы ИИ (post_reviews)
web/                     React-панель (Vite): тёмный дизайн по prototypes/design/, меню слева / вкладки внизу
test/                    автотесты (Vitest)
e2e/                     проверки в браузере (Vitest + playwright-core)
deploy/server/           скрипты на сервере для обновления (см. ниже)
```

Новая миграция — новый элемент в конце `migrations` со следующим номером. Старые не менять:
откат на прошлую сборку работает с уже обновлённой базой, поэтому миграции только добавляют.

## Автотесты и обновление сервера (GitHub Actions)

- **Тесты** (`.github/workflows/ci.yml`): каждый push в `main` — `typecheck`, `test`, `build`, `test:e2e`. Сервер не трогается.
- **Обновление сервера** (`.github/workflows/deploy.yml`): только вручную —
  GitHub → Actions → «Обновление сервера» → Run workflow, или
  `gh workflow run deploy.yml -R HartmannKazakhstan/hartmann-content-factory -f action=deploy`.
  - `deploy` — собрать и протестировать на машине GitHub, отправить архив `dist/` на сервер;
  - `rollback` — вернуть прошлую сборку;
  - `status` — что сейчас стоит.

На сервере (`/opt/content-factory/app`):

```
releases/<время>-<sha>/   последние 3 сборки
dist -> releases/...      текущая (её запускают content-web и content-worker)
```

Шаги `deploy`: распаковать архив от пользователя `content` → остановить службы → копия базы в
`/opt/content-factory/backups/pre-update/<сборка>/` (хранятся 3) → переключить `dist` → запустить службы →
дождаться `/api/health` с новой сборкой. Не ответила за 30 с — сами возвращаемся на прежнюю.

### Ключ обновлений

Отдельный пользователь `content-deploy` и ключ SSH только для GitHub Actions:

- в `authorized_keys` — `restrict,command="/usr/local/bin/content-deploy-gate"`: оболочки нет,
  проброса портов и терминала нет, выполняется только `deploy <sha>`, `rollback` или `status`;
- `sudo` разрешён только на `/usr/local/sbin/content-release` (`deploy/server/sudoers-content-deploy`);
- скрипт трогает только `/opt/content-factory/app`, копию базы и службы `content-web`/`content-worker`.

Секреты репозитория (задаются через `gh secret set`, в чат не попадают):
`DEPLOY_SSH_KEY` (закрытый ключ), `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS`.

Установка на сервер (от root, один раз):

```bash
install -m 755 content-deploy-gate /usr/local/bin/
install -m 700 content-release /usr/local/sbin/
install -m 440 sudoers-content-deploy /etc/sudoers.d/content-deploy && visudo -cf /etc/sudoers.d/content-deploy
useradd --system --create-home --home-dir /var/lib/content-deploy --shell /bin/sh content-deploy
install -d -m 700 -o content-deploy -g content-deploy /var/lib/content-deploy/.ssh
echo 'restrict,command="/usr/local/bin/content-deploy-gate" <открытый ключ>' > /var/lib/content-deploy/.ssh/authorized_keys
chown content-deploy: /var/lib/content-deploy/.ssh/authorized_keys && chmod 600 /var/lib/content-deploy/.ssh/authorized_keys
```
