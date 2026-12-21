---
type: task
status: closed
assignee:
blocked_by: []
---
# DNS-запись для content.mydash.asia

## Question

В панели hoster.kz (DNS домена mydash.asia) добавить A-запись `content` → `89.207.251.133`. HITL: делает пользователь (доступ к hoster.kz только у него), агент проверяет через `nslookup content.mydash.asia 8.8.8.8`. Результат: поддомен резолвится, можно выпускать сертификат certbot при деплое.

## Resolution

21.12.2026 пользователь добавил A-запись; `content.mydash.asia` → 89.207.251.133 (проверено через 8.8.8.8, 1.1.1.1, ns1.hoster.kz). Сертификат выпускается при деплое.
