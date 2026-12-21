# Публикация видео в Instagram, Facebook и Threads через API Meta

Исследование по тикету `docs/wayfinder/tickets/01-research-publish-meta.md`. Источники: официальная документация Meta for Developers (по состоянию на 2026-12-21). Пометка ⚠️ означает, что в документации этого нет или формулировки противоречат друг другу, и нужно проверить на практике.

## Главный вывод

- **Бесплатно и без App Review всё работает, если приложение обслуживает только наши аккаунты.** В документации Instagram прямо сказано: для сценария «приложение только для бизнеса, которым я владею или управляю» App Review **не требуется** (Standard Access) ([Instagram App Review](https://developers.facebook.com/docs/instagram-platform/app-review)). Standard Access выдаётся автоматически и работает для людей с ролью в приложении ([Access Levels](https://developers.facebook.com/docs/graph-api/overview/access-levels/)). Business Verification нужна только для Advanced Access, то есть для чужих аккаунтов.
- **Нужно одно приложение Meta типа Business**, в котором:
  - сотрудник Hartmann Kazakhstan с ролью в приложении и ролью на Странице Facebook;
  - продукт Instagram;
  - сценарий Threads;
  - аккаунт Threads, добавленный как Threads Tester.
- **Лимиты нам с запасом:**

  | Площадка | Лимит публикаций через API | Источник |
  |---|---|---|
  | Instagram | 100 постов за скользящие 24 часа | [Content Publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/) |
  | Facebook Reels | 30 Reels на Страницу за скользящие 24 часа | [Reels Publishing](https://developers.facebook.com/docs/video-api/guides/reels-publishing) |
  | Threads | 250 постов за скользящие 24 часа | [Threads Posts](https://developers.facebook.com/docs/threads/posts) |

- **Главные технические условия:**
  - Instagram и Threads забирают видео по **публичному HTTPS-URL**. Значит, наш VPS (mydash.asia) должен временно отдавать файл по ссылке.
  - Видео «как есть» должно подходить под спецификации: MP4/MOV, H.264/HEVC, AAC, 23–60 fps, ширина до 1920 px.
  - Ограничения по длине:
    - Instagram Reels: от 3 с до 15 мин, до 300 МБ;
    - Threads: до 5 мин, до 1 ГБ;
    - Facebook Reels: от 3 до 90 с. Более длинное видео идёт на Страницу как обычное видео через `/{page-id}/videos`.
- **Токены:**
  - Токен Страницы Facebook, полученный из долгоживущего токена пользователя, **не истекает**.
  - Токены Instagram (через Instagram Login) и Threads живут **60 дней**. Их нужно автоматически продлевать: не раньше чем через 24 часа после выдачи и до истечения. Удобно делать это кроном раз в неделю.
- **Отложенная публикация:**
  - Facebook умеет её нативно (`scheduled_publish_time`).
  - Instagram и Threads не умеют, поэтому расписание делаем своим планировщиком на сервере. Это совпадает с нашим «Режимом публикации».

## 1. Какое приложение и какие разрешения

### Общая схема
Одно приложение в [App Dashboard](https://developers.facebook.com/apps/) типа **Business**. Это бесплатно. Приложение должно быть привязано к бизнес-портфолио (Business Manager) Hartmann Kazakhstan.

### Instagram: два пути, выбираем один

| | Instagram API with **Instagram Login** | Instagram API with **Facebook Login for Business** |
|---|---|---|
| Нужна Страница Facebook | Нет: «does not require a Facebook Page to be linked» ([источник](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/)) | Да, аккаунт IG должен быть привязан к Странице |
| Разрешения на публикацию | `instagram_business_basic`, `instagram_business_content_publish` | `instagram_basic`, `instagram_content_publish`, `pages_read_engagement` (+ `ads_management`, `ads_read`, если у пользователя роль в Business Manager на Странице) |
| Хост API | graph.instagram.com | graph.facebook.com |
| Токен | Instagram User token, 60 дней, продлевается | Можно использовать токен Страницы (бессрочный) ⚠️ |
| Resumable upload (загрузка файла, а не URL) | ⚠️ в доке сказано, что только для Facebook Login | Да |

Источник по разрешениям: [Content Publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/).

**Рекомендация.** У нас всё равно есть Страница Facebook, и её надо подключить для публикации в Facebook. Поэтому удобнее путь **Facebook Login for Business**: один вход даёт доступ и к Странице, и к связанному Instagram, и долгоживущий токен. Запасной вариант — Instagram Login, если IG не привязан к Странице.

⚠️ Если на Странице включена Page Publishing Authorization (PPA), публикация заблокирована, пока PPA не пройдена ([Content Publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/)).

### Facebook (Страница)
- Разрешения: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`.
- Нужен токен Страницы от пользователя, который может выполнять задачу `CREATE_CONTENT` на Странице ([Reels Publishing](https://developers.facebook.com/docs/video-api/guides/reels-publishing), [Page Videos](https://developers.facebook.com/docs/graph-api/reference/page/videos/)).

### Threads
- В App Dashboard добавить сценарий **«Access the Threads API»**. У него свои **Threads App ID и App Secret**, использовать надо именно их ([Threads Get Started](https://developers.facebook.com/docs/threads/get-started)).
- Разрешения: `threads_basic` (для всех вызовов) и `threads_content_publish` ([Threads Posts](https://developers.facebook.com/docs/threads/posts)).
- Аккаунт Threads компании добавить в **App Roles → Roles → Add People → Threads Tester**, затем принять приглашение в Threads: Settings → Account → Website permissions.

⚠️ Можно ли держать Threads и Instagram/Facebook в одном приложении или Threads лучше вынести в отдельное, в доках явно не сказано. В любом случае для Threads используются отдельные ID и секрет.

## 2. Нужны ли App Review и Business Verification

- **Instagram:** таблица в [Instagram App Review](https://developers.facebook.com/docs/instagram-platform/app-review) для «My app is only for a business I own or manage» (Instagram Login или Facebook Login, Standard Access) показывает App Review **«Not required»**. App Review нужен только Tech Provider, который обслуживает чужие бизнесы (Advanced Access).
- **Общее правило Graph API:** Business-приложения автоматически получают Standard Access ко всем разрешениям своего типа. Standard Access можно запрашивать только у пользователей с ролью в приложении, и он «intended for apps that will only be used by people who have roles on them». «Business Verification is required to get Advanced Access» ([Access Levels](https://developers.facebook.com/docs/graph-api/overview/access-levels/)).
- **Threads:** без Advanced Access можно публиковать только от имени Threads Testers приложения ([Threads Posts](https://developers.facebook.com/docs/threads/posts)). Наш аккаунт будет тестером, поэтому App Review не нужен.

Итог: **для своих аккаунтов App Review и Business Verification не нужны.** Достаточно, чтобы человек, который логинится, имел роль в приложении (Admin/Developer/Tester), а аккаунт Threads был Threads Tester.

⚠️ Есть противоречие. Страница [Create a Meta app with Instagram](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/create-a-meta-app-with-instagram) пишет: «Instagram requires successful completion of the App Review process before your app can access live data». Там же сказано, что Business Verification нужна, чтобы перевести приложение в режим Live (publish). Это противоречит таблице на странице App Review. Если в режиме Development публикация на свой аккаунт не пройдёт, придётся пройти Business Verification (бесплатно, документы ТОО) и, возможно, App Review. Проверить на первом тестовом посте.

⚠️ **System User (Business Manager).** Это способ получить токен, не привязанный к личному аккаунту сотрудника. Однако [System Users overview](https://developers.facebook.com/docs/business-management-apis/system-users/overview) пишет, что для него нужны «app review (and Business verification) for the permissions». Срок жизни токена System User на этой странице не указан. Для старта используем обычный токен Страницы, к System User можно вернуться позже.

## 3. Как публиковать (пошагово по API)

### Instagram Reels
([Content Publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/), [IG User Media](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media))

1. `POST /{IG_ID}/media` с параметрами `media_type=REELS`, `video_url=<публичный URL>`, `caption`, опционально `share_to_feed`, `cover_url` или `thumb_offset`, `collaborators` (до 3), `location_id`, `trial_params`.
   Вместо URL можно использовать `upload_type=resumable` и загрузить файл на `rupload.facebook.com/ig-api-upload/{ver}/{container_id}`.
2. Ждать готовности контейнера: `GET /{container_id}?fields=status_code`. Возможные статусы: `IN_PROGRESS`, `FINISHED`, `ERROR`, `EXPIRED`, `PUBLISHED`. Опрашивать раз в минуту, не дольше 5 минут.
3. `POST /{IG_ID}/media_publish` с параметром `creation_id={container_id}`.

Ограничения:
- caption: до 2200 символов, 30 хештегов, 20 упоминаний;
- контейнер живёт 24 часа;
- можно создать не больше 400 контейнеров за 24 часа.

### Facebook Reels (видео до 90 с)
([Reels Publishing](https://developers.facebook.com/docs/video-api/guides/reels-publishing))

1. `POST /{page-id}/video_reels` с параметром `upload_phase=start`. В ответ приходят `video_id` и `upload_url`.
2. `POST rupload.facebook.com/video-upload/{video-id}`: заголовки `Authorization: OAuth <page token>`, `offset: 0`, `file_size`, в теле файл. Вместо файла можно передать заголовок `file_url`.
   Если используется URL, хост должен пускать user-agent `facebookexternalhit/1.1` (robots.txt).
3. `POST /{page-id}/video_reels` с параметрами `upload_phase=finish`, `video_id`, `video_state=PUBLISHED`, описанием и т. п.

### Facebook: обычное видео Страницы (длиннее 90 с или не 9:16)
([Video Publishing](https://developers.facebook.com/docs/video-api/guides/publishing), [Page Videos](https://developers.facebook.com/docs/graph-api/reference/page/videos/))

Используется `POST /{page-id}/videos` на `graph-video.facebook.com`. Варианты загрузки:
- `source` (файл в форме);
- `file_url`;
- resumable: `upload_phase=start/transfer/finish` или `/{app-id}/uploads`.

Есть параметры `title` и `description`.

### Threads (видео-пост)
([Threads Posts](https://developers.facebook.com/docs/threads/posts))

1. `POST /{threads-user-id}/threads` с параметрами `media_type=VIDEO`, `video_url=<публичный URL>`, `text`.
2. Подождать около 30 секунд. Документация рекомендует «Wait about 30 seconds before publishing», надёжнее проверять статус контейнера.
3. `POST /{threads-user-id}/threads_publish` с параметром `creation_id`.

Ограничение: текст до 500 символов, эмодзи считаются по числу байт UTF-8.

## 4. Ограничения по файлу

| Параметр | Instagram Reels | Facebook Reels | Threads видео |
|---|---|---|---|
| Контейнер | MP4/MOV, moov atom в начале, без edit lists | .mp4 (рекомендовано) | MP4/MOV, moov atom в начале, без edit lists |
| Видеокодек | H.264 или HEVC, progressive, closed GOP, 4:2:0 | — | H.264 или HEVC, progressive, closed GOP, 4:2:0 |
| Аудио | AAC, до 48 кГц, моно/стерео, 128 kbps | AAC-LC, 48 кГц, стерео, 128 kbps+ | AAC, до 48 кГц, моно/стерео, 128 kbps |
| FPS | 23–60 | 24–60 (постоянный) | 23–60 |
| Разрешение | ширина до 1920 px | рекомендовано 1080×1920, минимум 540×960 | ширина до 1920 px |
| Соотношение сторон | 0.01:1 – 10:1, рекомендовано 9:16 | 9:16 | 0.01:1 – 10:1, рекомендовано 9:16 |
| Битрейт видео | VBR до 25 Мбит/с | — | VBR до 100 Мбит/с |
| Длительность | 3 с – 15 мин | 3 – 90 с | до 300 с (5 мин) |
| Размер | до 300 МБ | — | до 1 ГБ |

Для обычного видео Страницы через `/videos` лимиты размера и длительности на странице справочника не указаны ⚠️.

**Следствие для «загружаем как есть».** Видео с телефона (MP4 H.264/HEVC, 30/60 fps, 1080×1920) обычно подходит. Но если Оператор пришлёт:
- ролик длиннее 5 мин, он не уйдёт в Threads;
- ролик длиннее 90 с, он не уйдёт в Facebook Reels (нужно публиковать как обычное видео);
- файл больше 300 МБ, он не уйдёт в Instagram;
- видео с битрейтом выше 25 Мбит/с, его не примет Instagram.

Нужна предварительная проверка через ffprobe и понятная ошибка-Уведомление. ⚠️ Telegram Bot API по умолчанию даёт скачать боту файл только до 20 МБ. Это вопрос отдельного тикета по боту.

## 5. Лимиты публикаций

| Площадка | Лимит | Как проверить |
|---|---|---|
| Instagram | 100 опубликованных через API постов за скользящие 24 ч (карусель = 1) | `GET /{IG_ID}/content_publishing_limit` |
| Instagram, контейнеры | 400 контейнеров за 24 ч | — |
| Facebook Reels | 30 за скользящие 24 ч на Страницу | — |
| Threads | 250 постов за скользящие 24 ч | ⚠️ эндпоинт `threads_publishing_limit` упоминается в справочнике, отдельно не проверялся |

⚠️ В доке Instagram в разделе про карусели упоминается лимит «50 published posts within a 24-hour period», который не согласован с цифрой 100. Для нас это не важно: мы публикуем единицы постов в день.

## 6. Токены: срок жизни и продление

| Токен | Срок | Продление | Источник |
|---|---|---|---|
| Короткий токен пользователя Facebook | ~1–2 ч | Обменять на долгоживущий: `GET /oauth/access_token?grant_type=fb_exchange_token&client_id&client_secret&fb_exchange_token` (с сервера) | [Long-lived tokens](https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived/) |
| Долгоживущий токен пользователя Facebook | ~60 дней | Повторный вход пользователя | там же |
| **Долгоживущий токен Страницы** | **не имеет срока**: «do not have an expiration date», но может быть аннулирован при смене пароля, снятии роли и т. п. ⚠️ условия не перечислены | Получить через `GET /{user-id}/accounts` с долгоживущим токеном пользователя | там же |
| Instagram User token (Instagram Login) | 60 дней | `GET graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token`; токен должен быть старше 24 ч и не истёкшим; после продления действует 60 дней | [refresh_access_token](https://developers.facebook.com/docs/instagram-platform/reference/refresh_access_token) |
| Threads: короткий | 1 ч | обмен: `GET /access_token?grant_type=th_exchange_token` | [Threads long-lived tokens](https://developers.facebook.com/docs/threads/get-started/long-lived-tokens) |
| Threads: долгоживущий | 60 дней | `GET /refresh_access_token?grant_type=th_refresh_token`; токен старше 24 ч и не истёкший. Если не продлить за 60 дней, токен истекает навсегда, нужен повторный вход | там же |

**Для сервиса:**
- хранить токены зашифрованно;
- раз в неделю кроном продлевать Instagram (если выбран Instagram Login) и Threads;
- при ошибке авторизации отправлять Уведомление Админу «переподключите аккаунт» с кнопкой OAuth-входа в панели.

## 7. Отложенная публикация средствами API

- **Facebook (видео Страницы):** `scheduled_publish_time`, от 10 минут до 6 месяцев вперёд, при `published=false` ([Page Videos](https://developers.facebook.com/docs/graph-api/reference/page/videos/)).
- **Facebook Reels:** `video_state=SCHEDULED` + `scheduled_publish_time`, от 10 минут до 29 дней вперёд ([Reels Publishing](https://developers.facebook.com/docs/video-api/guides/reels-publishing)).
- **Instagram:** параметра расписания нет. Документация лишь советует приложениям с отложенными постами самим соблюдать лимит. Контейнер живёт 24 часа, поэтому создавать его надо незадолго до публикации ([Content Publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/)).
- **Threads:** ⚠️ в документации расписание не описано, считаем, что его нет.

**Вывод:** расписание делаем своим планировщиком (очередь задач на VPS) единообразно для всех площадок. Нативное расписание Facebook не используем, чтобы логика была одна.

## 8. Что сделать по шагам (бесплатно)

1. Проверить, что Instagram компании — профессиональный (Business) аккаунт и привязан к Странице Facebook компании. Проверить, что у Страницы не висит незавершённая PPA.
2. В [Meta for Developers](https://developers.facebook.com/apps/) под аккаунтом админа Hartmann Kazakhstan создать приложение типа **Business** и привязать его к бизнес-портфолио компании.
3. Добавить продукты и сценарии:
   - Facebook Login for Business (Страницы и Instagram);
   - Instagram;
   - сценарий Threads API.

   Указать Redirect URI вида `https://mydash.asia/...` для OAuth.
4. Роли:
   - сотрудник, который будет подключать аккаунты, должен быть Admin или Developer приложения и иметь на Странице доступ с задачей «создание контента»;
   - аккаунт Threads компании добавить как Threads Tester и принять приглашение.
5. В панели Контент-завода сделать кнопки «Подключить Facebook/Instagram» и «Подключить Threads» (OAuth):
   - Facebook/Instagram: короткий токен → долгоживущий токен → бессрочный токен Страницы + `instagram_business_account` ID;
   - Threads: короткий токен → долгоживущий на 60 дней + крон продления.
6. На VPS отдавать файл Видео по временной публичной HTTPS-ссылке (для `video_url` и `file_url`). Для Facebook не блокировать `facebookexternalhit/1.1`.
7. Перед публикацией проверять файл через ffprobe по таблице из раздела 4. Неподходящие Площадки помечать ошибкой и отправлять Уведомление.
8. Сделать первый тестовый пост на каждую Площадку в режиме Development. Если Instagram откажет из-за режима приложения (⚠️ из раздела 2), пройти Business Verification. Это бесплатно.

Стоимость: Graph API, Instagram API и Threads API бесплатны. Платить не за что, кроме уже имеющегося VPS.
