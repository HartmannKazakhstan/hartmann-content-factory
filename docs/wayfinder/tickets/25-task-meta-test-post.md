---
type: task
status: closed
assignee: claude-session-25
blocked_by: [24]
---
# Пробный пост Meta: Instagram, Facebook, Threads

## Question

Проверка ⚠️ из тикетов [01](01-research-publish-meta.md) и [08](08-task-accounts-and-apps.md), вынесена отдельным ранним шагом (тикет [21](21-grilling-implementation-plan.md)): выходит ли пост в Instagram, на Странице Facebook и в Threads из приложения Meta в режиме разработки. Простым скриптом на сервере с ключами из `.env`, без экранов. Если Instagram (или другая) откажет — пользователь запускает бесплатную Business Verification, она идёт параллельно с частями 2–5.

HITL: какое Видео и текст публикуются — решает пользователь; пробные посты можно удалить вручную.

## Критерии приёмки

1. На каждой из трёх Площадок вышел пробный пост с видео — или есть точная ошибка Meta и запущена Business Verification.
2. Итог записан в Resolution (какие разрешения понадобились, что поменять в части 6).

## Resolution

Закрыт 21.12.2026 (принято пользователем), claude-session-25. **Режим разработки хватает: на всех трёх Площадках вышел пробный пост с Видео. App Review и Business Verification не нужны.** ⚠️ из тикетов 01 и 08 снят.

Пробные посты (Видео выбрал пользователь, 16 с, 1080×1920, **HEVC**/AAC, 29 МБ; короткие тексты написал ИИ сервиса: ffmpeg → `gpt-transcribe` → `gpt-6-luna`, ≈$0,001):
- Facebook Reels: https://www.facebook.com/reel/1932792391218215/
- Instagram Reels: https://www.instagram.com/reel/DhNe0nJKhyw/
- Threads: https://www.threads.com/@hartmann.kz/post/DhNfK-MhnMG

Скрипт пробы: [app/deploy/probes/meta-test-post.mjs](../../../app/deploy/probes/meta-test-post.mjs). Журналы без секретов лежат на сервере в `/opt/content-factory/probes/*.log`.

**Какие разрешения понадобились**
- Вход Facebook (обычный `scope`, без `config_id` Login for Business): `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `instagram_basic`, `instagram_content_publish`, `business_management`. Meta выдала все (тип USER). Человек на Странице имеет задачи MANAGE и CREATE_CONTENT, Instagram @hartmann.kz виден через `instagram_business_account` Страницы.
- Threads: `threads_basic`, `threads_content_publish`; hartmann.kz — Threads Tester.
- Адреса возврата `…/oauth/meta/callback` и `…/oauth/threads/callback` из кабинетов работают.

**Как публиковали (Graph API v23.0)**
- Facebook: `video_reels` start → загрузка байтов файла на `rupload.facebook.com` (без публичной ссылки) → finish `PUBLISHED` с токеном Страницы. Готово примерно за минуту, Meta сама делает проверку авторских прав.
- Instagram: `/{ig-id}/media` (`REELS`, `video_url`, `share_to_feed`) с токеном пользователя → опрос `status_code` до `FINISHED` → `media_publish`.
- Threads: `/{user-id}/threads` (`VIDEO`, `video_url`) → опрос `status` → `threads_publish`.
- Instagram и Threads забрали Видео по временной публичной HTTPS-ссылке с VPS. HEVC приняли все три Площадки.

**Что поменять в Части 6 ([тикет 30](30-task-part6-platforms.md))**
1. **Ключи Threads.** В `.env` и на экране «Ключи» нет `THREADS_APP_ID` и `THREADS_APP_SECRET`: у Threads свои ID и секрет, ключи Meta не подходят. Добавить их в группу Meta (на пробе их вводили вручную).
2. **ID Threads — только строкой.** В ответе `oauth/access_token` поле `user_id` — число больше 2^53, `JSON.parse` его округляет (…719 → …720), и публикация падает с ошибкой «Object … does not exist» (code 100, subcode 33). Брать `id` из `GET /me` (там строка) или разбирать ответ без потери точности. То же касается всех ID Meta: хранить их как строки.
3. **Токен.** Обмен кода на сервере сразу даёт токен пользователя Facebook примерно на 60 дней (`expires_at` 19.02.2027), а токен Страницы из `/me/accounts` бессрочный. Для Instagram (путь через вход Facebook) нужен токен пользователя. Значит, токен пользователя тоже придётся обновлять (повторный вход раз в ~60 дней, предупреждение за 7 дней), как и Threads. Либо проверить, принимает ли Instagram токен Страницы.
4. **Публичная ссылка на Видео.** На пробе файл лежал временно в `/assets/` сборки панели. В Части 6 нужен свой маршрут подписанных ссылок на 24 ч, как и задумано. Facebook ссылка не нужна: он принимает байты файла.
5. **Коды в журнале nginx.** Адрес возврата с `?code=` пишется в access.log nginx. Код одноразовый и сразу расходуется, но для `/oauth/` лучше отключить журнал или вырезать query.
6. **Вход по `scope` работает**, `config_id` (Login for Business) не нужен. Для аналитики (тикеты 35–36) к входу добавить `instagram_manage_insights`, `read_insights`, `threads_manage_insights`: в кабинете они уже есть, на пробе их не запрашивали.
7. Не проверено, осталось на приёмку Части 6: правка описания Reels на Facebook (тикет 14) и лимит размера `/videos`.

**Тексты (для Части 4, тикет 28):** пользователь сказал, что тексты публикаций всегда должны быть короткими: 1–2 предложения и немного хештегов на каждой Площадке.
