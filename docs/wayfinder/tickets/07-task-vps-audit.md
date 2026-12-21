---
type: task
status: closed
assignee: claude (сессия 21.12.2026)
blocked_by: []
---
# Осмотр VPS и домена mydash.asia

## Question

Что сейчас крутится на VPS с дашбордом: ОС, CPU/RAM/диск и свободное место, Docker/веб-сервер (nginx/caddy), как развёрнут текущий дашборд, есть ли доступ к DNS mydash.asia для поддомена `content`. HITL: пользователь даёт доступ (SSH) или выполняет чек-лист команд и присылает вывод. Результат: факты о сервере, на которые опираются стек и деплой.

## Resolution

Осмотр 21.12.2026 по SSH (root, ключ с ПК пользователя; только чтение).

- **Сервер:** Ubuntu 24.04, **1 vCPU, 1,9 ГБ RAM (свободно ~1,4 ГБ), swap нет**, диск 48 ГБ (свободно 35 ГБ). Нагрузка почти нулевая.
- **Что работает:** текущий дашборд — Next.js как systemd-сервис `hartmann-dashboard` на порту 3000 (~330 МБ RAM), за nginx. PM2 установлен, но не используется.
- **Веб:** nginx + certbot (Let's Encrypt, автопродление). Сайты: `mydash.asia`/`www` → :3000; `geely.mydash.asia` → :8775 (на 8775 сейчас ничего не слушает); `89.207.251.133.nip.io` → :3000. `client_max_body_size` 160m.
- **Нет:** Docker, PostgreSQL, Redis. **Есть:** Node 22.23, Python 3.12, ffmpeg 6.1.
- **DNS:** NS у hoster.kz (ns1–3.hoster.kz); поддомены уже заводились (geely). `content.mydash.asia` пока не существует — нужна A-запись → 89.207.251.133.
- **Безопасность:** ufw выключен; порт 3000 дашборда открыт в интернет напрямую (в обход HTTPS/nginx).

Выводы для стека: память — главное ограничение (Docker + Postgres + Redis + локальный Bot API server на 1,9 ГБ без swap рискованно); всё остальное (nginx, certbot, systemd, ffmpeg, Node) уже есть.
