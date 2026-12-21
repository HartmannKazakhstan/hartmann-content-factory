---
type: task
status: closed
assignee: claude-session-16
blocked_by: [15]
---
# Подготовка сервера под сервис

## Question

На VPS по решению тикета [10](10-grilling-stack-architecture.md): swap 2 ГБ; пользователь Linux и папка `/opt/content-factory`; Redis (только 127.0.0.1, лимит памяти); локальный telegram-bot-api server (api_id/api_hash из `.env`); каркас служб systemd «веб» и «работник» с лимитами памяти; адрес `content.mydash.asia` в nginx и сертификат certbot; по решению тикета [15](15-grilling-security-access.md): включить ufw — сначала разрешить 22, затем 80 и 443, проверить, что SSH и `mydash.asia` работают, а порт 3000 снаружи закрыт; папка бэкапов (7 копий); пара ключей шифрования бэкапов — открытый на сервер, закрытый пользователь сохраняет в менеджер паролей (на сервере не остаётся); права 600 на `.env`. Дашборд не трогать. HITL: доступ по SSH и любые изменения сервера — с подтверждения пользователя. Результат: сервер готов принять деплой, проверено `free -h`, `systemctl status`, `curl -I https://content.mydash.asia`.

## Resolution

Сделано 21.12.2026 по SSH (root, ключ с ПК пользователя). Каждый шаг пользователь подтверждал. Дашборд `hartmann-dashboard` не трогали, он работает.

**Что на сервере теперь**

| Что | Как |
|---|---|
| Swap | `/swapfile` 2 ГБ, в `/etc/fstab`, `vm.swappiness=10` |
| Пользователь | системный `content` (без входа); `www-data` в группе `content` |
| Папки | `/opt/content-factory/` (750): `app/` (код), `data/` (700: база, Видео, `bot-api/`), `backups/` (700), `public/` (заглушка); `.env` — 600, владелец `content`, пока пустой |
| Redis 7.0 | apt; `bind 127.0.0.1 -::1`, `maxmemory 64mb`, `noeviction`, служба `MemoryMax=128M`; включён |
| Bot API 10.5 | собран в Docker (`ubuntu:24.04`, g++) на ПК пользователя, commit `5df614c`, → `/usr/local/bin/telegram-bot-api`; служба `telegram-bot-api`: `--local`, `127.0.0.1:8081`, `--dir=/opt/content-factory/data/bot-api`, `MemoryMax=256M`, ключи из `.env`. **Установлена, не запущена**: `TELEGRAM_API_ID`/`TELEGRAM_API_HASH` пользователь введёт в панели при деплое |
| Службы «веб» / «работник» | `content-web` (`node dist/web.js`, 200M/256M), `content-worker` (`node dist/worker.js`, 300M/384M); пользователь `content`, `.env`, `ProtectSystem=strict`, писать можно только в `/opt/content-factory`. Выключены до деплоя |
| Сайт | `/etc/nginx/sites-available/content-factory`: `content.mydash.asia` → заглушка из `public/`; certbot `--redirect`, сертификат продлевается сам. Прокси на 127.0.0.1 добавится при деплое |
| ufw | включён: только 22, 80, 443 (сначала разрешён SSH, страховка «выключить через 5 мин» снята после проверки) |
| Бэкапы | `age` 1.1.1; открытый ключ — `/opt/content-factory/backup.pub`; закрытый ключ пользователь сохранил сам, на диск сервера он не попадал (проверено поиском) |

Бюджет памяти служб (жёсткие лимиты): веб 256 + работник 384 + Redis 128 + Bot API 256 ≈ 1 ГБ максимум, плюс дашборд ~400 МБ; swap — запас.

**Проверки:** `free -h` — swap 2 ГБ; `systemctl` — дашборд, nginx, Redis active, наши три службы loaded/disabled; `curl -I https://content.mydash.asia` → 200; `mydash.asia` → 307 (как раньше); новое SSH-подключение работает; порты 3000 и 6379 снаружи закрыты.

**Попутно (по просьбе пользователя):** удалён старый проект Geely (служба, сайт nginx, пароли, сертификат `geely.mydash.asia`, `/opt/geely-m7`, пользователь `geelym7`); архив у пользователя на ПК (`geely-m7-backup.tar.gz`). Запись `geely` в DNS у hoster.kz осталась.

**Созрело:**
- Тикет [17 — закрыть вход по паролю в SSH](17-task-ssh-hardening.md): сейчас root пускают по паролю.
- Пожелание пользователя: в панели экран «Ключи» для ввода всех ключей → вписано в тикет [11](11-prototype-panel-ux.md).
- В тикет деплоя (когда появится): прокси в nginx на `content-web`, включить службы, ввести ключи в панели и запустить `telegram-bot-api`, узкое право на его перезапуск (sudoers/polkit).
