---
type: research
status: closed
assignee:
blocked_by: []
---
# API аналитики наших аккаунтов на 7 Площадках

## Question

Какие цифры по **своим** аккаунтам отдаёт официальный API каждой Площадки (YouTube Analytics, Instagram/Facebook Insights, Threads Insights, TikTok, VK stats, Telegram): подписчики, прирост и **отписки** по дням, просмотры/охват/досмотры/вовлечённость по каждой публикации; задержка данных, глубина истории, разрешения. Таблица «Площадка × метрика: есть/нет/как». Вывод: что можно показать в ежедневном Отчёте аналитики.

## Resolution

Отписки по дням напрямую есть у YouTube (`subscribersLost`), Instagram (`follows_and_unfollows`), VK (`partnerStats` → `unsubscribe_action`), Facebook (`page_daily_unfollows_unique`, нужно проверить на нашей Странице) и TikTok бизнес-аккаунта (`daily_lost_followers`, данные сторонних коннекторов ⚠️).
Threads отдаёт только текущее число подписчиков. Telegram-бот видит число участников и вступления/выходы. Здесь прирост считаем по своим ежедневным снимкам; полная статистика Telegram есть только через MTProto с аккаунта человека.
Задержка данных 24–72 ч, поэтому Отчёт дня N описывает N-1/N-2. Историю храним у себя: у Instagram `follower_count` только за 30 дней, у Facebook запрос не больше 90 дней.
VK `stats.get` перестал поддерживаться 11.12.2026, нужен `partnerStats`. Все API бесплатны.
Подробно: [docs/research/analytics-apis.md](../../research/analytics-apis.md)
