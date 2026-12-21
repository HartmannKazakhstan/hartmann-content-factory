---
type: task
status: open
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
