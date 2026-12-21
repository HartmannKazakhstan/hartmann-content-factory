---
type: task
status: open
assignee: claude-session-16
blocked_by: [15]
---
# Подготовка сервера под сервис

## Question

На VPS по решению тикета [10](10-grilling-stack-architecture.md): swap 2 ГБ; пользователь Linux и папка `/opt/content-factory`; Redis (только 127.0.0.1, лимит памяти); локальный telegram-bot-api server (api_id/api_hash из `.env`); каркас служб systemd «веб» и «работник» с лимитами памяти; адрес `content.mydash.asia` в nginx и сертификат certbot; по решению тикета [15](15-grilling-security-access.md): включить ufw — сначала разрешить 22, затем 80 и 443, проверить, что SSH и `mydash.asia` работают, а порт 3000 снаружи закрыт; папка бэкапов (7 копий); пара ключей шифрования бэкапов — открытый на сервер, закрытый пользователь сохраняет в менеджер паролей (на сервере не остаётся); права 600 на `.env`. Дашборд не трогать. HITL: доступ по SSH и любые изменения сервера — с подтверждения пользователя. Результат: сервер готов принять деплой, проверено `free -h`, `systemctl status`, `curl -I https://content.mydash.asia`.
