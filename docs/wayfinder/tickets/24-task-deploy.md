---
type: task
status: closed
assignee: claude-session-24
blocked_by: [23]
---
# Деплой: сервис на content.mydash.asia, ключи, /privacy и /terms, мониторинг

## Question

Пункт карты про деплой, по решению тикета [21](21-grilling-implementation-plan.md) — сразу после Части 1. Дальше все части принимаются на сервере.

- nginx: прокси `content.mydash.asia` на `content-web` (127.0.0.1), статика панели, отдельный `location /api/uploads` по тикету [20](20-research-browser-video-upload.md) (`proxy_request_buffering off`, `client_max_body_size 2100m`, таймауты 120 с). Настройки дашборда не трогать.
- Включить `content-web` и `content-worker` в автозапуск (тикет [16](16-task-server-prep.md)); после тикета [22](22-task-project-setup.md) они уже запущены кнопкой «Обновление сервера», веб слушает `127.0.0.1:3100`.
- Пользователь вводит ключи на экране «Ключи»; после `TELEGRAM_API_ID`/`TELEGRAM_API_HASH` запускается `telegram-bot-api`; узкое право sudoers/polkit только на `systemctl restart telegram-bot-api`.
- Страницы `/privacy` и `/terms` (их требует Google, тикет [08](08-task-accounts-and-apps.md)).
- Мониторинг без внешних сервисов: работник раз в 5 мин проверяет службы, Redis, Bot API, память и диск; при сбое — Уведомление Админу в Telegram; в панели «последняя проверка».
- Инструкция восстановления из Резервной копии — заготовка (сами копии — тикет 33).

HITL: любые изменения сервера — с подтверждения пользователя. Ключи в чат не писать.

## Критерии приёмки

1. `https://content.mydash.asia` открывает панель, вход работает с компьютера и телефона.
2. Все ключи введены в панели, «Проверить» у каждого — «работает».
3. Бот отвечает через локальный Bot API.
4. `/privacy` и `/terms` открываются.
5. `free -h` и `systemctl`: службы в пределах лимитов, дашборд работает, порты снаружи только 22/80/443.
6. Остановка одной службы вручную — через ≤ 5 мин Уведомление в Telegram.

## Resolution

Сделано 21.12.2026 (claude-session-24). Каждый шаг на сервере пользователь подтверждал; дашборд `mydash.asia` не трогали, он работает.

**Код** (коммит e5d7d48, выкачен «Обновлением сервера», база schema 3, 53 автотеста):
- Мониторинг без внешних сервисов (`app/src/services/monitor.ts`): работник раз в 5 мин — `content-web` (+ `/api/health`), `telegram-bot-api` (когда заданы api_id/hash), Redis (PING), nginx, память (свободно ≥ 150 МБ, swap ≤ 1 ГБ), диск (≥ 3 ГБ и ≥ 10%); веб раз в минуту — работник. Сбой подтверждается повтором через 30 с; Уведомление Админам (панель + Telegram) при сбое и при восстановлении, без повторов. Пороги пока в коде — в Настройки (тикет 26).
- Блок «Сервер» с последней проверкой — на главной у Админа.
- `/privacy` и `/terms` (`app/src/legal.ts`): RU + EN, без входа, ссылки на YouTube ToS и Google Privacy Policy, отзыв доступа и удаление данных. `CONTACT_EMAIL` не задан — на страницах «администратору сервиса».
- Заготовка восстановления из копии — `app/deploy/RESTORE.md` (до тикета 33).

**Сервер:**
| Что | Как |
|---|---|
| nginx | `deploy/server/nginx-content-factory.conf` → `/etc/nginx/sites-available/content-factory`; `/assets/` из `app/dist/public` (кэш на год), `/api/uploads` без буфера до 2100 МБ / 120 с, остальное → 127.0.0.1:3100; копия старого — `/root/content-factory.nginx.bak-ticket24` |
| Автозапуск | `content-web`, `content-worker`, `telegram-bot-api` — enabled |
| Перезапуск Bot API из панели | **polkit** вместо sudo (у служб `NoNewPrivileges=yes`, sudo не работает): `/etc/polkit-1/rules.d/50-content-factory.rules` — пользователю `content` только `restart telegram-bot-api`; проверено: stop и другие службы — запрещено |
| `.env` | `PUBLIC_URL`, `BOT_API_RESTART_CMD`, `TELEGRAM_BOT_API_URL=http://127.0.0.1:8081` + все ключи (введены в панели); копии — `backups/env-before-ticket24`, `backups/env-before-local-botapi` |
| Bot API | запущен панелью после ввода api_id/hash; бот вышел из облачного (`logOut`) и работает через локальный |

**Приёмка (пользователь, 21.12.2026):**
1. Панель на `https://content.mydash.asia`, вход с компьютера и телефона — ✅ (первый Админ создан на `/setup`, Telegram привязан).
2. Все 6 групп ключей — «работает» (OpenAI, Meta, Google, Buffer, Telegram, Apify) — ✅; проверка Buffer на настоящем токене прошла.
3. Бот отвечает через локальный Bot API — ✅.
4. `/privacy`, `/terms` — 200 — ✅.
5. `free -h`: доступно 1,2 ГБ, swap не занят; веб 36/256 МБ, работник 14/384, Bot API 30/256, Redis 3/128; дашборд и nginx active; снаружи только 22/80/443 (3000 и 8081 не отвечают) — ✅.
6. Redis остановлен вручную в 11:28:32 UTC → «Сбой на сервере: Redis» через 4 мин 41 с, после запуска — «Восстановлено»; оба сообщения пришли в Telegram — ✅.

**Дальше:** приёмка тикета 23 «Основа» на сервере (в его чате).
