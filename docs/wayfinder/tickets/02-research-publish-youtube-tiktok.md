---
type: research
status: closed
assignee:
blocked_by: []
---
# API публикации: YouTube и TikTok

## Question

Как загрузить Shorts на наш YouTube-канал (YouTube Data API: квота на videos.insert, OAuth, требование аудита для публичных видео у непроверенных проектов) и видео в наш TikTok (Content Posting API: аудит приложения, приватность до аудита, лимиты, direct post vs upload to inbox)? Сравнить с платными посредниками (Ayrshare, Upload-Post и аналоги) по цене минимального тарифа — снимают ли они проблему аудита TikTok. Вывод: рекомендуемый путь для каждой Площадки при минимальном бюджете.

## Resolution

- YouTube: напрямую через Data API, $0. С 2026-11-02 видео из непроверенных проектов больше не блокируются в приватном режиме, аудит не нужен. Квота: 100 загрузок в день. OAuth нужно перевести в Production, иначе refresh token живёт 7 дней. Shorts — вертикальное или квадратное видео до 3 минут.
- TikTok: свой app без аудита публикует только SELF_ONLY, а аудит прямо запрещает «утилиту для загрузки в аккаунты вашей команды». Своим приложением публично не опубликовать.
- Посредники снимают проблему: Buffer Free $0 (3 канала, API, TikTok business ⚠️ проверить на деле), Upload-Post Basic $16–24/мес, Ayrshare от $149/мес (дорого).
- Путь: YouTube напрямую. TikTok через Buffer Free, запасной вариант Upload-Post Basic. Адаптер публикации для каждой Площадки выбирается в настройках.
- Подробности и ссылки: [docs/research/publish-youtube-tiktok.md](../../research/publish-youtube-tiktok.md)
