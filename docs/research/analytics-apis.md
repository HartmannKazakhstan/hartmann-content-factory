# API аналитики наших аккаунтов на 7 Площадках

Дата исследования: 2026-12-21. Источники: официальная документация разработчиков. ⚠️ отмечено то, что не удалось подтвердить первоисточником (страница не читается автоматически, данные из сторонних коннекторов или противоречие в документации).

## Главный вывод

1. **Отписки по дням напрямую отдают 4 Площадки из 7:** YouTube (`subscribersLost`), Instagram (`follows_and_unfollows`), Facebook (`page_daily_unfollows_unique`, ⚠️ см. ниже), VK (`unsubscribe_action` в `partnerStats`). TikTok для бизнес-аккаунтов тоже, по сторонним коннекторам (`daily_lost_followers`, ⚠️).
2. **Threads не отдаёт отписки и историю подписчиков:** только текущее `followers_count`. Прирост считаем сами: раз в сутки сохраняем снимок, разница = **чистый прирост** (без разделения на «пришли/ушли»).
3. **Telegram-канал:** Bot API даёт только число участников (`getChatMemberCount`) и события вступления/выхода (`chat_member`), если бот админ. Полная статистика (`stats.getBroadcastStats`, просмотры постов) доступна **только с пользовательского аккаунта** через MTProto, и только каналам «определённого размера». Минимальный вариант: бот-админ считает вступления/выходы сам — это даёт и прирост, и отписки по дням с момента подключения.
4. **Задержка данных 24–72 ч** почти везде (YouTube 48–72 ч, Instagram до 48 ч, TikTok 24–48 ч, Facebook раз в 24 ч). Значит ежедневный Отчёт аналитики честно описывает **позавчера/вчера**, а не «сегодня». Счётчики «здесь и сейчас» (подписчики, просмотры ролика) берём отдельными вызовами без задержки и храним снимки сами.
5. **Историю надо копить у себя с первого дня:** Instagram `follower_count` — только 30 дней, Facebook — 2 года и не более 90 дней за запрос, VK — день-интервал не больше месяца за запрос, Threads — ничего.
6. **VK: `stats.get` и `stats.getPostReach` перестали поддерживаться 11.12.2026** — использовать только `partnerStats.*`.
7. **Порог 100 подписчиков** у Instagram (подписчики/отписки) и Facebook (100 лайков страницы) — если на аккаунте меньше, данных не будет.

**Что показывать в ежедневном Отчёте:** по каждой Площадке — подписчики сейчас, прирост за сутки, отписки за сутки (где есть; иначе «чистый прирост» с пометкой), топ Публикаций за период по просмотрам/охвату/вовлечённости, досмотры (YouTube, Instagram Reels, TikTok бизнес, Facebook видео). Для «почему залетел» ИИ сравнивает метрики Публикации со средними по аккаунту.

## Таблица «Площадка × метрика»

Легенда: ✅ есть в API · 🟡 есть частично / с оговорками · ❌ нет · ⚠️ не подтверждено первоисточником.

| Метрика | YouTube | Instagram | TikTok | Telegram-канал | VK | Facebook | Threads |
|---|---|---|---|---|---|---|---|
| Подписчики сейчас | ✅ Data API `channels.list` `subscriberCount` (⚠️ может быть округлено) | ✅ `followers_count` поля профиля | ✅ `follower_count` (Display API, `user.info.stats`) / `/business/get/` | ✅ Bot API `getChatMemberCount` | 🟡 ⚠️ через `groups.getById` `members_count` (в `partnerStats` нет) | ✅ `page_follows` | ✅ `followers_count` (без истории) |
| Прирост по дням | ✅ `subscribersGained`, `day` | ✅ `follower_count` (новые подписки за день, 30 дней) / `follows_and_unfollows` | 🟡 ⚠️ `daily_new_followers` (Business API) | 🟡 MTProto `followers_graph` / бот считает `chat_member` | ✅ `subscribe_action`, `interval=day` | ✅ `page_daily_follows_unique` | ❌ только снимки своими силами |
| **Отписки по дням** | ✅ `subscribersLost` | ✅ `follows_and_unfollows` (с разбивкой `follow_type`) | 🟡 ⚠️ `daily_lost_followers` | 🟡 MTProto графики ⚠️ / бот видит выходы через `chat_member` | ✅ `unsubscribe_action` | 🟡 ✅ `page_daily_unfollows_unique` (приблизительно; ⚠️ `page_fan_removes` удалён 15.11.2025) | ❌ |
| Просмотры Публикации | ✅ `views` | ✅ `views` (в разработке) | ✅ `view_count` (Display) / `video_views` (Business) | 🟡 только MTProto (просмотры поста) | ✅ `views` | ✅ `post_media_view` / видео-метрики | ✅ `views` (в разработке) |
| Охват Публикации | ❌ (нет «reach»; ⚠️ есть показы thumbnail в YouTube Studio, не в API Analytics) | ✅ `reach` | 🟡 ⚠️ `reach` (Business API) | ❌ | ✅ `reach` (all / subscribers / viral) | ✅ `post_total_media_view_unique` | ❌ |
| Досмотры / время просмотра | ✅ `averageViewDuration`, `averageViewPercentage`, `estimatedMinutesWatched` | ✅ `ig_reels_avg_watch_time`, `ig_reels_video_view_total_time` | 🟡 ⚠️ `average_time_watched`, `full_video_watched_rate`, `total_time_watched` (Business API) | ❌ | ❌ (в `partnerStats` нет watch time) | ✅ `post_video_avg_time_watched` | ❌ |
| Вовлечённость | ✅ `likes`, `comments`, `shares` | ✅ `likes`, `comments`, `shares`, `saved`, `total_interactions` | ✅ `like_count`, `comment_count`, `share_count` | 🟡 MTProto (реакции, пересылки) | ✅ `likes`, `comments`, `shares`, `hides` | ✅ реакции/комменты/шеры | ✅ `likes`, `replies`, `reposts`, `quotes`, `shares` |
| Задержка | 48–72 ч | до 48 ч | 24–48 ч для дневных (⚠️) | онлайн (бот) | ⚠️ не указана | обновление раз в 24 ч | ⚠️ не указана |
| Глубина истории | вся история канала | `follower_count` 30 дн; медиа 2 года | ⚠️ ограничена | только с момента подключения бота | день — макс. 1 мес/запрос; контент — 1 год/запрос | 2 года, ≤90 дней за запрос | с 13.04.2024; подписчики — без истории |
| Разрешения | `yt-analytics.readonly` (+ `youtube.readonly`) | `instagram_business_basic` + `instagram_business_manage_insights` (или `instagram_basic` + `instagram_manage_insights` + `pages_read_engagement`) | Display: `user.info.stats`, `video.list`; Business: ⚠️ `user.insights`, `video.insights` | бот-админ; MTProto — пользователь-админ | токен пользователя или сообщества | `read_insights` + `pages_read_engagement`, Page token | `threads_basic` + `threads_manage_insights` |

## Детали по Площадкам

### YouTube (YouTube Analytics API + Data API)
- `subscribersGained` / `subscribersLost` — «сколько раз подписались / отписались», в отчётах по каналу учитываются все места подписки. Источник: https://developers.google.com/youtube/analytics/metrics
- По видео: `views`, `averageViewDuration`, `averageViewPercentage` (с 13.12.2021 без зацикленных клипов), `likes`, `comments`, `shares`, `estimatedMinutesWatched`. Отчёт «Top videos» — до 200 видео за запрос, `sort` обязателен. https://developers.google.com/youtube/analytics/channel_reports
- Задержка обработки «обычно 48–72 часа»; для текущих счётчиков — Data API `videos.list`. https://developers.google.com/youtube/analytics/data_model
- Стоимость: бесплатно, квоты Data API (см. publish-youtube-tiktok.md).

### Instagram (Instagram Platform, бизнес-аккаунт)
- Уровень аккаунта: `follows_and_unfollows` — «число аккаунтов, которые подписались, и число тех, кто отписался или ушёл из Instagram», период `day`, разбивка `follow_type` (`FOLLOWER`, `NON_FOLLOWER`, `UNKNOWN`). `follower_count` — новые подписки по дням, «отписавшиеся не вычитаются», только последние 30 дней. Также `reach`, `views`, `profile_views`, `accounts_engaged`, `total_interactions`. https://developers.facebook.com/docs/instagram-platform/api-reference/instagram-user/insights
- Не отдаются при < 100 подписчиков: `follower_count`, `follows_and_unfollows`, демография.
- Задержка до 48 ч; без `since/until` берутся последние 24 ч; при отсутствии данных — пустой массив, а не 0.
- Reels: `views`, `reach`, `ig_reels_avg_watch_time`, `ig_reels_video_view_total_time`, `likes`, `comments`, `shares`, `saved`, `total_interactions`; хранение до 2 лет; `impressions` устарел для медиа после 02.07.2024. https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights
- С Instagram Login недоступны `viewers`, `reposts`, `total_*`, `active_follower_count` — если они нужны, подключать через Facebook Login / бизнес-портфолио.

### TikTok
- **Display API** (то же приложение, что для публикации): `/v2/user/info/` с `user.info.stats` → `follower_count`, `likes_count`, `video_count`; видео-объект → `view_count`, `like_count`, `comment_count`, `share_count`. Только текущие счётчики, без дневной истории и досмотров. https://developers.tiktok.com/doc/tiktok-api-v2-get-user-info · https://developers.tiktok.com/doc/tiktok-api-v2-video-object
- **TikTok API for Business → Organic API → Accounts** (для бизнес-аккаунтов): `/business/get/` (профиль + дневные метрики), `/business/video/list/` (метрики постов). По официальной странице о задержке: текущее число подписчиков без задержки, дневные метрики (чистый прирост, просмотры профиля, аудитория) — 24–48 ч по UTC. https://business-api.tiktok.com/portal/docs/organic-api-overview/v1.3 · https://business-api.tiktok.com/portal/docs/accounts-insights-data-latency/v1.3 · https://business-api.tiktok.com/portal/docs/get-post-data-of-a-tiktok-account/v1.3
- ⚠️ Точные поля (`daily_new_followers`, `daily_lost_followers`, `average_time_watched`, `full_video_watched_rate`, `reach`) и скоупы (`user.insights`, `video.insights`) подтверждены только сторонними коннекторами (Metricool, Porter Metrics, Adverity) — портал TikTok рендерится JS и не читается автоматически. Metricool: «для личных аккаунтов TikTok не даёт дневные прирост/отписки, для бизнес — даёт»; удалённые фейки могут не попадать в `daily_lost_followers`. https://help.metricool.com/en/article/tiktok-metrics-1hnbc9r · https://portermetrics.com/en/connectors/fields/tiktok-organic/
- ⚠️ Нужна отдельная регистрация приложения в TikTok for Business и одобрение — проверить при реализации.

### Telegram-канал
- Bot API: `getChatMemberCount` — число участников; апдейт `chat_member` — смена статуса участника, «бот должен быть администратором» и явно включить `chat_member` в `allowed_updates`. У объекта Message нет поля просмотров, методов статистики нет. https://core.telegram.org/bots/api
- MTProto: `stats.getBroadcastStats` — `followers` (начало/конец периода), `views_per_post`, `shares_per_post`, `reactions_per_post`, графики `growth_graph`, `followers_graph`, `mute_graph`, `interactions_graph`, `recent_posts_interactions`. Доступно админам каналов «определённого размера» (порог — серверная настройка, флаг `can_view_stats`). «Only users can use this method» — бот не может. https://core.telegram.org/api/stats · https://core.telegram.org/method/stats.getBroadcastStats
- ⚠️ Что в `followers_graph` есть серии «вступили/вышли» — видно в приложениях Telegram, но в документации API не описано.
- Вариант для MVP: бот-админ (он же публикует) логирует вступления/выходы и раз в сутки снимает `getChatMemberCount`. Просмотры постов — только через MTProto-сессию пользователя (отдельное решение, риск блокировки сессии ⚠️).

### VK
- `stats.get` и `stats.getPostReach` «перестанут поддерживаться 11 декабря 2026», рекомендовано `partnerStats`. https://dev.vk.ru/ru/method/stats.get
- `partnerStats.getGeneralStatsByPeriod`: токен пользователя **или сообщества**; `interval` = day/week/month; поля `reach`, `views`, `likes`, `comments`, `shares`, `hides`, `subscribe_action`, `unsubscribe_action`; фильтр по типам `owner/post/clip/video/story`. Лимит периода за запрос: day — 1 месяц, week — 6 мес, month — 1 год. https://dev.vk.ru/ru/method/partnerStats.getGeneralStatsByPeriod
- `partnerStats.getContentStatsByPeriod`: по конкретным единицам контента (`post`, `clip`, `video`, `story`) — `views`, `likes`, `shares`, `hides`, `reach` (all/subscribers/viral), `comments`; максимум 1 год; времени просмотра нет. https://dev.vk.ru/ru/method/partnerStats.getContentStatsByPeriod
- ⚠️ Абсолютного числа подписчиков в `partnerStats` нет — брать `members_count` из `groups.getById` (не проверено в этом исследовании).
- ⚠️ Известны расхождения цифр API с интерфейсом статистики (обсуждение на Хабре, относилось к старому `stats.get`). https://qna.habr.com/q/663887

### Facebook (Страница)
- Метрики Страницы: `page_follows`, `page_daily_follows`, `page_daily_follows_unique`, `page_daily_unfollows_unique` (day/week/days_28, приблизительные), `page_media_view`, `page_video_views`; поста: `post_video_avg_time_watched` и др. Только последние 2 года, ≤90 дней за запрос `since/until`, большинство метрик обновляется раз в 24 ч. Нужно ≥100 лайков Страницы. Права: `read_insights`, `pages_read_engagement`, Page token человека с задачей ANALYZE. https://developers.facebook.com/docs/graph-api/reference/insights
- Устаревшие с 15.11.2025: `page_fans` → `page_follows`; `page_fan_adds`, `page_fan_removes` — без замены; `page_impressions*` → `page_media_view`; `post_impressions*` → `post_media_view`; с июня 2025 `*_impressions_unique` → `*_total_media_view_unique`. https://developers.facebook.com/docs/platforminsights/page/deprecated-metrics
- ⚠️ Справочник всё ещё листает `page_fan_removes`, хотя страница устаревших метрик говорит обратное; а «к 15.06.2026 часть метрик удалена для всех версий» (полный список не прочитан). Перед реализацией проверить вызовом `page_daily_unfollows_unique` на нашей Странице.

### Threads
- Публикация: `views` (в разработке), `likes`, `replies`, `reposts`, `quotes`, `shares`. Пользователь: `views` (ряд по дням), `likes`, `reposts`, `quotes`, `replies`, `clicks`, `followers_count` (только итог, **без** `since/until`), `follower_demographics` (≥100 подписчиков). Самая ранняя дата — 13.04.2024. Права `threads_basic` + `threads_manage_insights`. Метрики отписок нет. https://developers.facebook.com/docs/threads/insights

## Следствия для архитектуры
- Нужна своя таблица ежедневных снимков (`площадка, дата, подписчики, прирост, отписки, источник=api|snapshot`) — для Threads, Telegram и для хранения истории дольше лимитов API.
- Сбор в отчёт — ночью по UTC с поправкой на задержку: в Отчёте дня N показывать дневные метрики за N-2 / N-1 и явно подписывать дату.
- Все официальные API бесплатны; платных сервисов не требуется. Telegram-статистика просмотров — единственное место, где нужна MTProto-сессия пользователя (решение отложить).
