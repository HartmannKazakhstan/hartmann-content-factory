---
type: task
status: closed
assignee: claude (сессия 21.12.2026, вторая)
blocked_by: [1, 2, 3]
---
# Проверка бизнес-аккаунтов и создание приложений разработчика

## Question

По итогам research-тикетов: пошаговый чек-лист для пользователя — проверить тип каждого из 6 аккаунтов (профессиональный Instagram привязан к странице Facebook, TikTok бизнес, Telegram-канал с ботом-админом), создать приложения (Meta, Google Cloud, TikTok Developers), запустить нужные проверки/аудиты, создать Telegram-бота. Результат: где лежат ключи (только .env на сервере), какие проверки ещё идут.

## Assets

- Чек-лист для пользователя: [accounts-checklist.md](../../setup/accounts-checklist.md) (21.12.2026). Ждём сводку от пользователя.

## Прогресс

- 21.12.2026 Telegram: бот @hartmann_content_bot создан и стал админом канала @hartmann_content. Токен у пользователя.
- 21.12.2026 Telegram: api_id и api_hash с my.telegram.org получены, лежат у пользователя. Раздел Telegram готов.
- 21.12.2026 Instagram: профессиональный аккаунт типа «Бизнес» (подтверждено). Привязка к Странице и Threads — уточняются.
- 21.12.2026 Instagram привязан к Странице Facebook (подтверждено пользователем).
- 21.12.2026 Threads: профиль компании создан пользователем из рабочего Instagram. Проверка аккаунтов Meta готова; дальше — бизнес-портфолио и приложение.
- 21.12.2026 Бизнес-портфолио «Оборудование Для Автосервиса» (Meta Business Suite) содержит Страницу «Оборудование для автосервиса» и Instagram @hartmann.kz. Второе портфолио hel.performance.kz пустое — не используем.
- 21.12.2026 Meta: приложение «Hartmann Content Factory» создано пользователем (сценарий Threads API отмечен; есть ли сценарии Facebook/Instagram — проверяется).
- 21.12.2026 Meta: в одном приложении есть сценарии Threads API, «Управление сообщениями и контентом в Instagram», «Управляйте всем на своей Странице» (плюс лишние Live Video и oEmbed — не мешают). Статус «Не опубликовано» = режим разработки, оставляем. Второе приложение не нужно.
- 21.12.2026 Meta/Threads: настройки сохранены — redirect https://content.mydash.asia/oauth/threads/callback, uninstall …/oauth/threads/uninstall, delete …/oauth/threads/delete.
- 21.12.2026 Meta/Threads: аккаунт Threads hartmann.kz добавлен тестировщиком Threads, приглашение принято (через приложение Threads). Профиль Threads общедоступный.
- 21.12.2026 Meta: App ID/Secret и Threads App ID/Secret сохранены у пользователя в менеджере паролей.
- 21.12.2026 Meta/Instagram (вход через Facebook): добавлены instagram_basic, instagram_content_publish, instagram_manage_insights, pages_show_list, pages_read_engagement, business_management.
- 21.12.2026 Meta/Facebook Login for Business: Valid OAuth Redirect URI https://content.mydash.asia/oauth/meta/callback сохранён.
- 21.12.2026 Meta/Страница: добавлены pages_manage_posts и read_insights. Раздел Meta (Facebook, Instagram, Threads) готов; приложение в режиме разработки, App Review не запускали.
- 21.12.2026 Google: первый проект content-factory не нашёлся (под почтой был только hartmann-dashboard); создан заново. API, включённые в первый раз, могли попасть в hartmann-dashboard — безвредно.
- 21.12.2026 Google: YouTube Data API v3 и YouTube Analytics API включены в проекте content-factory.
- 21.12.2026 Google: экран согласия OAuth создан в проекте content-factory (App name Hartmann Content Factory, Audience External).
- 21.12.2026 Google: кнопка Publish app неактивна, пока не заполнен Branding. Заполняем: home page https://content.mydash.asia, privacy https://content.mydash.asia/privacy, terms https://content.mydash.asia/terms. ⚠️ При реализации сервис должен отдавать эти страницы (простые тексты), иначе Google может отозвать.
- 21.12.2026 Google: Branding заполнен, приложение опубликовано (Publish app нажат; ожидаемый статус In production). Верификацию не подавали.
- 21.12.2026 Google: OAuth client «content-factory-web» (Web application, redirect https://content.mydash.asia/oauth/google/callback) и API key «youtube-search» (только YouTube Data API v3, только IP 89.207.251.133) созданы; Client ID/Secret и API key у пользователя в менеджере паролей. Раздел Google готов.
- 21.12.2026 TikTok: аккаунт компании — бизнес; Buffer зарегистрирован (Free), канал TikTok подключён. Остались: API key Buffer и тест публичности.
- 21.12.2026 TikTok/Buffer: тестовая публикация через Buffer Free вышла **публичной** (ролик «Случай на диагностике», проверено агентом без входа на tiktok.com/@hartmannkz). Запасной Upload-Post не нужен.

## Resolution

Закрыт 21.12.2026. Все 6 Площадок подготовлены, приложения созданы, платных шагов не было.

**Аккаунты**
- Telegram: бот @hartmann_content_bot — админ канала @hartmann_content (право публикации). Получены api_id/api_hash для локального Bot API server.
- Meta: бизнес-портфолио «Оборудование Для Автосервиса» содержит Страницу «Оборудование для автосервиса» и Instagram @hartmann.kz (тип «Бизнес», привязан к Странице). Threads hartmann.kz создан, профиль общедоступный.
- YouTube: канал под Google-аккаунтом, владеющим проектом content-factory.
- TikTok: @hartmannkz — бизнес-аккаунт.

**Приложения и доступы**
- Meta: одно приложение «Hartmann Content Factory» (режим разработки, App Review и Business Verification не запускались). Сценарии: Threads API (threads_basic, threads_content_publish, threads_manage_insights; hartmann.kz — Threads Tester, приглашение принято), Instagram через вход Facebook (instagram_basic, instagram_content_publish, instagram_manage_insights, pages_show_list, pages_read_engagement, business_management), Страница (pages_manage_posts, read_insights).
- Google: проект content-factory, включены YouTube Data API v3 и YouTube Analytics API; экран согласия External, **In production**, верификацию не подавали; скоупы youtube.upload, youtube.readonly, yt-analytics.readonly и (с 21.12.2026, по [тикету 14](14-research-edit-published-posts.md)) youtube.force-ssl для правки вышедших видео; все 4 внесены в Data Access, Google пометил «Approval required», проверку не подаём. OAuth client «content-factory-web» (Web application). API key «youtube-search» ограничен YouTube Data API v3 и IP 89.207.251.133.
- TikTok: через Buffer Free (канал TikTok подключён). Тестовая публикация вышла **публичной** — запасной Upload-Post не нужен.

**Адреса возврата OAuth** (зафиксированы в кабинетах):
- Google: `https://content.mydash.asia/oauth/google/callback`
- Meta: `https://content.mydash.asia/oauth/meta/callback`
- Threads: `https://content.mydash.asia/oauth/threads/callback`, uninstall `…/oauth/threads/uninstall`, delete `…/oauth/threads/delete`

**Где ключи:** у пользователя в менеджере паролей (токен бота, api_id/api_hash, Meta App ID/Secret, Threads App ID/Secret, Google Client ID/Secret, Google API key, Buffer API key). При деплое переносятся в `.env` на сервере (права 600); в чат и репозиторий не попадают. OpenAI-ключ — также при деплое.

**Что ещё не проверено (на этап реализации)**
- ⚠️ Meta: первый тестовый пост в Instagram/Facebook/Threads из режима разработки. Если Instagram откажет, пройти бесплатную Business Verification.
- ⚠️ Сервис должен отдавать `https://content.mydash.asia/privacy` и `/terms` (указаны в Branding Google). Без них Google может отозвать доступ.
- ⚠️ При первом подключении YouTube Google покажет «unverified app» — это ожидаемо, жмём «Продолжить».
- Подключение аккаунтов (OAuth) делается кнопками в панели после деплоя.
