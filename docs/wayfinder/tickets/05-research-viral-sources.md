---
type: research
status: closed
assignee:
blocked_by: []
---
# Источники вирусных роликов и самый дешёвый сборщик

## Question

Как раз в 3 дня находить выстрелившие ролики по нашим Темам на YouTube (официальный API: поиск, квоты, сортировка по просмотрам, фильтр по дате/региону/языку) и в TikTok/Instagram (Apify-акторы и аналоги: цена за 1000 результатов, бесплатный кредит, надёжность, юридические риски). Оценить стоимость в месяц при ~10 Темах и подборке раз в 3 дня. Вывод: самый дешёвый рабочий вариант.

## Resolution

- YouTube: официальный Data API бесплатен. У `search.list` свой лимит 100 вызовов в сутки, нам нужно ~3. Сортировка `order=viewCount`, фильтры `publishedAfter`, `regionCode=KZ`, `relevanceLanguage=ru`; просмотры добираем через `videos.list`.
- TikTok и Instagram: официального пути нет (TikTok Research API только для академических организаций; Instagram Hashtag Search не отдаёт просмотры, лимит 30 хэштегов в неделю). Берём Apify-акторы apidojo: ~$0.30/1000 (TikTok) и ~$0.50/1000 (Instagram).
- Итого ≈ $2–4/мес. Это покрывается бесплатными $5 в месяц на Apify, фактически $0. Запасной вариант — clockworks/apify-акторы, ≈ $15–20/мес.
- Подробности и источники: [docs/research/viral-sources.md](../../research/viral-sources.md)
