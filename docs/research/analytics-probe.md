# Проба полей аналитики на наших аккаунтах (тикет 35)

Дата: 23.12.2026. Пробные запросы **только на чтение** с сервера (`ssh root@VPS 'node --input-type=module -' < app/deploy/probes/analytics-probe.mjs`, файл на сервер не копировался). Ключи из `/opt/content-factory/.env`, в выводе вырезаны. Ничего не публиковалось и не менялось. Дополняет [analytics-apis.md](analytics-apis.md) (тикет 04): там — что обещает документация, здесь — что реально пришло.

## Главное

1. **Новые разрешения OAuth не нужны и переподключать ничего не надо.** Права для аналитики уже выданы при подключении в Части 6 (тикет 30): токены Meta — `read_insights`, `instagram_manage_insights`; Google — `yt-analytics.readonly`; Threads — insights отвечают. Всё проверено ответами 200.
2. **`page_daily_unfollows_unique` у Facebook работает** (на нашей Странице пришла 1 отписка 14.12). `page_fans` и `page_fan_removes` удалены («must be a valid insights metric»), как и `post_impressions*`.
3. **Порог 100 подписчиков нас не касается:** Facebook — 183, Instagram — 8 351. Цифры подписок и отписок приходят. Как API ведёт себя меньше 100, на наших аккаунтах проверить нельзя. Если Страница упадёт ниже 100, показываем «—» с подсказкой, как решено в тикете 18. По документации, при отсутствии данных приходит пустой ответ.
4. **TikTok через Buffer: по Публикациям цифры есть, по аккаунту — нет.** Buffer отдаёт по каждому посту просмотры, реакции, комментарии, репосты, охват, общее и среднее время просмотра. Есть и сводка за период. Подписчиков сейчас, пришло и ушло (`daily_lost_followers`) в API Buffer нет. Для них нужно своё приложение TikTok или снимок публичного профиля (варианты ниже).
5. **Задержка у YouTube — 3 дня.** 23.12 последний день с данными по каналу — 20.12. Утренний дневной Отчёт за позавчера будет почти всегда с пометкой «⏳ данные неполные» по YouTube, и цифры досчитаются позже. У Instagram последний полный день — 21.12, у Facebook цифры есть и за 23.12, у Threads — за 21.12.
6. **Instagram отвечает и с бессрочным токеном Страницы** (профиль, insights аккаунта и Reels). Для аналитики можно не зависеть от токена пользователя на ~60 дней. Подходит ли он и для публикации, здесь не проверялось.

## Что пришло: набор цифр тикета 18 × Площадка

✅ — пришло на наших аккаунтах · 🟡 — с оговоркой · ❌ — нет, в Отчёте «—».

| Цифра (тикет 18) | YouTube | Facebook | Instagram | Threads | TikTok (Buffer) |
|---|---|---|---|---|---|
| Подписчики сейчас | ✅ `channels.statistics.subscriberCount` (679) | ✅ `followers_count` (183) / `page_follows` по дням | ✅ `followers_count` (8 351) | ✅ `followers_count` (503) | 🟡 в Buffer нет → снимок профиля через Apify (решение); проверено и через приложение дашборда: 5 359 |
| Пришло за день | ✅ `subscribersGained` | ✅ `page_daily_follows_unique` | ✅ `follower_count` по дням (только 30 дней) / `follows_and_unfollows` → `FOLLOWER` | ❌ (только чистый прирост по снимкам) | ❌ |
| Ушло за день | ✅ `subscribersLost` | ✅ `page_daily_unfollows_unique` | ✅ `follows_and_unfollows` → `NON_FOLLOWER` | ❌ | ❌ |
| Просмотры | ✅ `views` (канал по дням, видео) | ✅ `page_media_view` по дням; Reels — `fb_reels_total_plays` | ✅ `views` (аккаунт и Reels) | ✅ `views` (аккаунт по дням и пост) | ✅ `views` (пост и сводка) |
| Охват | ❌ | ✅ `page_total_media_view_unique`; пост — `post_total_media_view_unique` | ✅ `reach` (аккаунт по дням и Reels) | ❌ | 🟡 `reach`: в сводке есть (32 566 за 30 дн.), у свежего поста пока 0 |
| Вовлечённость | ✅ `likes`+`comments`+`shares` (сохранений нет) | ✅ `page_post_engagements`; пост — `post_activity_by_action_type`, у Reels `comments`/`likes` summary | ✅ `likes`, `comments`, `shares`, `saves`, `total_interactions` | ✅ `likes`, `replies`, `reposts`, `quotes`, `shares` | ✅ `reactions`, `comments`, `shares` (+ `engagementRate`) |
| Средний досмотр | ✅ `averageViewDuration` (с), `averageViewPercentage` | ✅ `post_video_avg_time_watched` (мс), есть и кривая удержания | ✅ `ig_reels_avg_watch_time` (мс) | ❌ | ✅ `averageTimeWatched` (с), `totalTimeWatched` (мин) |
| Число вышедших Публикаций | из своей базы | из своей базы | из своей базы | из своей базы | из своей базы (Buffer: `postCount`) |

## Подробности по Площадкам

### YouTube
- Токен Google: `youtube.force-ssl`, `youtube.readonly`, `youtube.upload`, `yt-analytics.readonly`, то есть всё нужное уже есть.
- Отчёт канала `dimensions=day`: `subscribersGained`, `subscribersLost`, `views`, `estimatedMinutesWatched`, `averageViewDuration`, `averageViewPercentage`, `likes`, `comments`, `shares` — все колонки пришли. `likes` бывает отрицательным за день (снятые лайки, 20.12 = −1).
- По видео (`dimensions=video`) за 30 дней цифры есть. Видео, вышедшее 22.12, через сутки ещё пустое, поэтому текущие просмотры свежего видео берём из Data API `videos.statistics` (42 просмотра у видео от 22.12).
- `averageViewPercentage` у Shorts бывает больше 100 % (повторы), например 102,67 и 108,56. В Отчёте показываем как есть или ограничиваем на 100 %: это решается в тикете 37.
- Охвата нет — «—», как решено.

### Facebook (Страница «Оборудование для автосервиса», 183 подписчика)
- Токены: пользователя и Страницы бессрочные (`expires_at: 0`), права `read_insights`, `pages_read_engagement` и другие.
- Страница по дням: `page_follows`, `page_daily_follows(_unique)`, `page_daily_unfollows_unique`, `page_media_view`, `page_total_media_view_unique`, `page_post_engagements`, `page_video_views`, `page_views_total` — все 200, цифры по 23.12 включительно.
- Пост и Reels: `post_media_view`, `post_total_media_view_unique`, `post_activity_by_action_type`, `post_video_avg_time_watched`; `/{video}/video_insights` отдаёт `fb_reels_total_plays`, `post_video_avg_time_watched`, `post_video_view_time`, `post_video_retention_graph`, `post_video_followers`.
- Счётчики `shares` и `comments` у объекта поста требуют `pages_read_user_content` (ошибка #10). Это право нам не нужно: те же цифры дают `post_activity_by_action_type` и поля `comments`/`likes` с `summary` у объекта Reels.

### Instagram (@hartmann.kz, 8 351 подписчик)
- Аккаунт: `follower_count` по дням (только последние 30 дней), `follows_and_unfollows` с разбивкой `follow_type`. `FOLLOWER` — пришли, `NON_FOLLOWER` — ушли: за 16–21.12 `FOLLOWER` = 24, и это совпадает с суммой `follower_count` за те же дни; `NON_FOLLOWER` = 5. Для одного дня работает окно `since/until` на сутки (7 и 2).
- `reach` по дням и за период, `views`, `accounts_engaged`, `total_interactions`, `likes`, `comments`, `shares`, `saves`, `profile_views` — 200.
- Reels: `views`, `reach`, `likes`, `comments`, `shares`, `saved`, `total_interactions`, `ig_reels_avg_watch_time`, `ig_reels_video_view_total_time` — 200. `plays` и `impressions` устарели. В списке допустимых есть ещё `reposts`, `follows`, `profile_visits`, `reels_skip_rate`, `facebook_views`, `crossposted_views`.
- Всё то же самое отвечает и с токеном Страницы.

### Threads (@hartmann.kz, 503 подписчика)
- `threads_insights`: `views` — ряд по дням (больше, чем в тикете 04), `likes`, `replies`, `reposts`, `quotes` — итог за период, `clicks` пустой, `followers_count` — только текущее число.
- Пост: `views`, `likes`, `replies`, `reposts`, `quotes`, `shares`.
- Пришло и ушло — нет. Охвата и досмотра нет. Чистый прирост считаем по своим снимкам, как решено.

### TikTok (hartmannkz через Buffer)
- У канала в Buffer есть права TikTok `user.insights`, `video.insights`, `user.info.stats`. Но это права приложения Buffer, сами цифры аккаунта Buffer в своём API не отдаёт.
- `post(id).metrics`: `views`, `reactions`, `comments`, `shares`, `reach`, `totalTimeWatched` (мин), `averageTimeWatched` (с), `engagementRate`. Обновляются примерно раз в сутки (`metricsUpdatedAt`). Пост от 22.12: 571 просмотр, 11,86 с в среднем.
- `aggregatedPostMetrics` (организация, канал, период): `postCount`, `views`, `reach`, `reactions`, `comments`, `shares`, время просмотра. За 30 дней: 15 постов, 38 494 просмотра.
- **Нет:** подписчиков сейчас, пришло и ушло (`daily_lost_followers`), дневного ряда по аккаунту. В схеме Buffer таких полей нет.

## Подписчики TikTok: варианты

**Решение пользователя 24.12.2026: вариант 2 — снимок публичного профиля через Apify раз в сутки** (подписчики сейчас + чистый прирост «чист.»; пришло/ушло — «—»). Подключение через приложение TikTok дашборда (вариант 2а ниже) рассмотрено и не выбрано; оно остаётся запасным, если Apify окажется ненадёжным.

**Что нашлось в дашборде (23.12, только чтение, в дашборде ничего не менялось):**
- У дашборда есть своё приложение TikTok (Login Kit / Display API, не Business API) с правами `user.info.basic`, `user.info.profile`, `user.info.stats`, `video.list`. Токен хранится во внешнем Redis дашборда. Access token живёт сутки, refresh token — до 15.07.2027. Дашборд обновляет токен сам, когда его открывают.
- Один запрос `GET /v2/user/info/` с действующим токеном дашборда, без обновления: **`follower_count` = 5 359** (точно, официально), `likes_count` 22 421, `video_count` 353.
- `daily_new_followers` / `daily_lost_followers` это приложение не даёт: они есть только в Business API. Значит, пришло и ушло по-прежнему «—», зато подписчики сейчас и чистый прирост — точные и бесплатные, без Apify.
- Дашборд сам копит снимки подписчиков TikTok (Redis `hartmann:social:followers:tiktok`) с 07.12, но только в дни, когда его открывают: есть пропуски 08.12, 12–13.12, 16.12, 19–20.12.

**Вариант 2а (не выбран, запасной):** подключить Контент-завод к тому же приложению TikTok своим входом. Ключи приложения перенести на экран «Ключи», владелец аккаунта один раз входит, Контент-завод хранит свой токен и делает свои ежедневные снимки. Дашборд не трогаем. ⚠️ Проверить в тикете 36: не отзывает ли второй вход того же пользователя токен дашборда (документацию TikTok прочитать не удалось). Нужен адрес возврата `content.mydash.asia` в кабинете приложения TikTok или вход по QR (так сделано в дашборде). Брать токен дашборда напрямую нельзя: при обновлении TikTok выдаёт новый refresh token, и два сервиса будут сбивать друг друга.

1. **«—» в Отчёте**: по TikTok только цифры Публикаций из Buffer. Ничего делать не надо.
2. **Снимок публичного профиля раз в сутки** (Apify, ключ `APIFY_TOKEN` уже есть для Подборки идей): число подписчиков сейчас и чистый прирост с пометкой «чист.», как у Threads. Пришло и ушло отдельно не получить. Стоит центы в месяц. Точный актор и цену проверить в тикете 36.
3. **Своё приложение TikTok** (API for Business, Organic API Accounts или Display API с `user.info.stats`): регистрация и проверка приложения TikTok, вход владельца аккаунта. Даёт подписчиков сейчас, а в Business API — ещё `daily_new_followers` и `daily_lost_followers`. Долго и не гарантировано, отдельный тикет.

## Для тикета 36 (сбор)
- Графы Meta: мы на `v23.0`, а Meta в ссылках пагинации уже отдаёт `v27.0`. Метрики выше работают на v23.0. При переходе на новую версию перепроверить список устаревших метрик.
- Хранить свои ежедневные снимки (тикет 18): Instagram отдаёт `follower_count` только за 30 дней, Threads и TikTok-сводка — без истории подписчиков.
- Дневной Отчёт: YouTube почти всегда приходит позже (⏳), досчёт выпуска в панели обязателен.
