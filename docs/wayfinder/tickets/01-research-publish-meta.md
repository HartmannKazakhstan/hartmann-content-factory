---
type: research
status: closed
assignee:
blocked_by: []
---
# API публикации: Instagram, Facebook, Threads

## Question

Как опубликовать видео (Reels / видео страницы / пост Threads) от имени нашего бизнес-аккаунта через официальные API Meta? Нужны: какое приложение и разрешения, нужен ли App Review / Business Verification для публикации **на свои** аккаунты, ограничения по файлу (длина, размер, формат), лимиты публикаций в сутки, срок жизни токенов и как их продлевать, можно ли запланировать публикацию средствами API. Вывод: что реально работает бесплатно и что нужно сделать по шагам.

## Resolution

- Для публикации только на свои аккаунты App Review и Business Verification не нужны (Standard Access). Хватает одного бесплатного приложения Meta типа Business, людей с ролью в приложении и аккаунта Threads в роли Threads Tester. ⚠️ Одна страница доков Instagram этому противоречит, поэтому первый тестовый пост покажет, так ли это.
- Лимиты публикаций за 24 часа: Instagram 100, Facebook Reels 30, Threads 250.
- Файл: Instagram Reels — от 3 с до 15 мин и до 300 МБ; Facebook Reels — от 3 до 90 с (длиннее идёт как обычное видео Страницы); Threads — до 5 мин и до 1 ГБ. Instagram и Threads забирают видео по публичному HTTPS-URL с нашего VPS.
- Токены: токен Страницы бессрочный. Токены Instagram (через Instagram Login) и Threads живут 60 дней, их продлевает крон.
- Расписание есть в API только у Facebook. Для Instagram и Threads делаем свой планировщик.
- Подробности и шаги: [docs/research/publish-meta.md](../../research/publish-meta.md)
