# Правка уже опубликованных постов через API площадок

Исследование по тикету `docs/wayfinder/tickets/14-research-edit-published-posts.md`. Источники: официальная документация Google for Developers (YouTube Data API v3), Meta for Developers (Instagram Platform, Graph API, Pages API, Video API, Threads API), Telegram Bot API, Buffer (developers.buffer.com, support.buffer.com), TikTok for Developers. Состояние на 2026-12-21. Пометка ⚠️ значит, что документация об этом молчит или противоречит сама себе. Такие места нужно проверить на практике.

## Главный вывод

- **Через API можно поправить пост на YouTube, Facebook и Telegram.**
  - На YouTube для этого не хватает выданных scope, нужен ещё `youtube.force-ssl`.
  - На Facebook текст поста меняется документированно. Правка описания у видео и Reels в документации описана плохо, это нужно проверить (⚠️).
  - В Telegram можно менять подпись к сообщению бота, ограничения по времени для каналов в доке нет.
- **Instagram, Threads и TikTok не дают менять подпись через API.**
  - В Instagram у опубликованного медиа через API меняется только `comment_enabled` (включить или выключить комментарии). Подпись не меняется.
  - В Threads API нет метода правки. Есть только удаление.
  - В TikTok Content Posting API нет метода правки.
- **Buffer не правит пост в TikTok после публикации.** В API Buffer есть мутация `editPost`, но в доке не сказано, что она меняет уже опубликованный пост в соцсети (⚠️). Справка Buffer говорит, что опубликованный пост нельзя изменить или удалить через Buffer.

| Площадка | Что можно изменить | Метод | Нужный scope | Есть в выданных? | Ограничения | Источник |
|---|---|---|---|---|---|---|
| YouTube | Название, описание, теги, категория и др. | `PUT videos.update` с `part=snippet` | `youtube`, `youtube.force-ssl` или `youtubepartner` | **Нет.** `youtube.upload` в списке метода нет | 50 единиц квоты за вызов, из 10 000 в сутки. Лимита на число правок в доке нет | [videos.update](https://developers.google.com/youtube/v3/docs/videos/update), [квоты](https://developers.google.com/youtube/v3/determine_quota_cost) |
| Instagram | **Только** вкл/выкл комментариев. Подпись нельзя | `POST /{ig-media-id}?comment_enabled=` | `instagram_basic`, `instagram_manage_comments`, `pages_read_engagement` | **Нет.** Нет `instagram_manage_comments` | Других ограничений в доке нет | [IG Media](https://developers.facebook.com/docs/instagram-platform/reference/instagram-media) |
| Facebook, пост | Текст поста (`message`) | `POST /{page-post-id}` | `pages_manage_posts` + токен Страницы | Да | Пост можно править только тем приложением, которое его создало | [Pages API: Posts](https://developers.facebook.com/docs/pages-api/posts), [Page Post](https://developers.facebook.com/docs/graph-api/reference/page-post/) |
| Facebook, видео и Reels | ⚠️ Метод есть, но список полей в доке не найден | `POST /{video-id}` | ⚠️ не указан. Для публикации: `pages_manage_posts`, `pages_read_engagement`, `pages_show_list` | Для публикации — да | ⚠️ про Reels ничего не сказано | [Video API reference](https://developers.facebook.com/documentation/video-api/reference), [Page Videos](https://developers.facebook.com/docs/graph-api/reference/page/videos/) |
| Threads | **Ничего.** Метода правки нет | — (только `DELETE /{threads-media-id}`) | Для удаления: `threads_basic` + `threads_delete` | `threads_delete` нет | Удаление: 100 в сутки на аккаунт | [Publishing reference](https://developers.facebook.com/docs/threads/reference/publishing), [Delete posts](https://developers.facebook.com/docs/threads/posts/delete-posts) |
| Telegram (канал) | Подпись к медиа | `editMessageCaption` | Бот — админ канала (см. ниже) | Да, бот уже публикует | Подпись 0–1024 символа. 48 ч — только для бизнес-сообщений, для каналов лимита в доке нет | [editMessageCaption](https://core.telegram.org/bots/api#editmessagecaption) |
| TikTok (через Buffer) | **Ничего** | — | — | — | Ни у TikTok, ни у Buffer нет правки опубликованного поста | [TikTok Content Posting](https://developers.tiktok.com/doc/content-posting-api-get-started), [Buffer API reference](https://developers.buffer.com/reference.html) |

## 1. YouTube Data API v3

**Можно.** Метод `videos.update` ([дока](https://developers.google.com/youtube/v3/docs/videos/update)).

- **Что передавать.** Если обновляем `snippet`, то обязательны `snippet.title` и `snippet.categoryId`. Описание и теги формально не обязательны, но **если их не передать, они стираются**. В доке сказано, что при обновлении части `snippet.description` и `snippet.tags` очищаются, если их нет в запросе. Поэтому правильный порядок такой:
  1. прочитать видео через `videos.list` (1 единица квоты);
  2. изменить нужное поле;
  3. отправить весь `snippet` целиком: `title`, `categoryId`, `description`, `tags`.
- **Ещё ловушка.** `snippet.defaultAudioLanguage` при обновлении сбрасывается на `en-US`, если его не передать. Его тоже лучше передавать.
- **Scope.** В доке метода указаны только `youtube`, `youtubepartner` и `youtube.force-ssl`. **`youtube.upload` в этом списке нет.**
  - ⚠️ Описание `youtube.upload` в [списке scope Google](https://developers.google.com/identity/protocols/oauth2/scopes) звучит как «Manage your YouTube videos», то есть «управлять видео». Это сбивает с толку, но в доке `videos.update` этого scope нет, так что считаем, что его не хватает.
  - Нам подойдёт `youtube.force-ssl`. Его описание: «See, edit, and permanently delete your YouTube videos, ratings, comments and captions».
- **Квота.** `videos.update` стоит 50 единиц, общий дневной лимит проекта — 10 000 единиц ([таблица квот](https://developers.google.com/youtube/v3/determine_quota_cost)). Получается около 200 правок в сутки, если на квоту больше ничего не тратить.
- **Число правок.** Лимита в доке нет. Есть одно исключение: пока идёт эксперимент Test & Compare для названия, `snippet.title` менять нельзя.

## 2. Instagram Graph API (вход через Facebook)

**Подпись изменить нельзя.**

- В справочнике [IG Media](https://developers.facebook.com/docs/instagram-platform/reference/instagram-media) раздел Updating описывает `POST /{ig-media-id}` так: «Enable or disable comments on an Instagram Media». Единственный параметр — `comment_enabled` (`true` или `false`). Поля `caption` там нет.
- Поиск по документации Instagram Platform тоже не нашёл способа изменить подпись. Подпись задаётся только при создании контейнера (`POST /{ig-user-id}/media`, параметр `caption`).
- Для включения и выключения комментариев с входом через Facebook нужны `instagram_basic`, `instagram_manage_comments` и `pages_read_engagement`. Если у пользователя приложения есть роль в Business Manager на связанной Странице, нужен ещё `ads_management` или `ads_read`. **`instagram_manage_comments` у нас не выдан.**
- Вывод: если в Instagram ошиблись в подписи, через API есть только один путь — удалить пост вручную и опубликовать заново. ⚠️ Удаления медиа через API в справочнике IG Media мы тоже не видим, его нужно делать в приложении.

## 3. Facebook Graph API (Страница)

### Обычный пост Страницы — можно
- В гайде [Pages API: Posts](https://developers.facebook.com/docs/pages-api/posts) есть раздел «Update a Post»: `POST /{page_post_id}` с новым `message`.
- **Важное ограничение из гайда:** приложение может править только те посты, которые само создало. Для наших постов это выполняется.
- Нужен токен Страницы с `pages_manage_posts`. Пользователь должен уметь выполнять задачи `CREATE_CONTENT`, `MANAGE` и `MODERATE` на Странице. `pages_manage_posts` у нас **есть**.
- В справочнике [Page Post](https://developers.facebook.com/docs/graph-api/reference/page-post/) в разделе Updating перечислено много полей: `message`, `is_hidden`, `is_published`, `privacy` и др. ⚠️ Там не сказано, какие поля к каким типам постов применимы.
- ⚠️ Противоречие. Общий справочник [Post](https://developers.facebook.com/docs/graph-api/reference/post/) в разделе Updating пишет, что на этом узле операция недоступна. А справочник Page Post и гайд Pages API говорят, что для постов Страницы она работает. Для Страницы ориентируемся на Page Post и Pages API.

### Видео и Reels — ⚠️ проверить на практике
- [Справочник Video API](https://developers.facebook.com/documentation/video-api/reference) называет `POST /{video-id}` так: «Create or update fields and edges on a published Video». Там же есть `DELETE /{video-id}`.
- В справочнике [Page Videos](https://developers.facebook.com/docs/graph-api/reference/page/videos/) сказано: «Use the Video endpoint to update a Video».
- ⚠️ Но в самом справочнике узла [Video](https://developers.facebook.com/docs/graph-api/reference/video/) (текущая версия и v19.0) раздела Updating **нет**. Там только Reading, Publishing и Edges. Значит, в доке нет списка полей, которые можно менять (например, `description`, `title`/`name`), и не указаны нужные разрешения.
- ⚠️ В гайде [Reels Publishing](https://developers.facebook.com/docs/video-api/guides/reels-publishing) `description` и `title` упоминаются только при публикации. Про правку Reels после публикации ничего нет.
- Практический план: проверить `POST /{video-id}` с `description` на тестовом Reel токеном Страницы (`pages_manage_posts`). Если не получится — пробовать `POST /{post-id}` с `message` для поста, к которому привязано видео.

## 4. Threads API

**Править нельзя.**

- В справочнике [Publishing](https://developers.facebook.com/docs/threads/reference/publishing) пять методов: создать контейнер, опубликовать, проверить статус, сделать репост и удалить. Метода правки нет.
- В [журнале изменений Threads API](https://developers.facebook.com/documentation/threads/changelog) про правку постов тоже ничего нет. ⚠️ В приложении Threads правка есть (15 минут), но API об этом молчит.
- **Удаление для справки.** `DELETE /{threads-media-id}`, добавлено 6 марта 2025 ([Delete posts](https://developers.facebook.com/docs/threads/posts/delete-posts)).
  - Нужно разрешение `threads_delete`: «Required for making any delete calls». **У нас его нет.**
  - Лимит: 100 удалений в сутки на аккаунт.
- Вывод: исправить пост в Threads можно только так: удалить его и опубликовать заново. Для этого нужен `threads_delete`.

## 5. Telegram Bot API

**Можно.** Метод [`editMessageCaption`](https://core.telegram.org/bots/api#editmessagecaption).

- **Параметры:** `chat_id` (или `@username` канала), `message_id`, новая `caption`. Также `parse_mode` или `caption_entities` и `show_caption_above_media`.
- **Лимит подписи:** 0–1024 символа после разбора разметки.
- **Время.** В доке есть ограничение только для бизнес-сообщений: сообщения, которые отправил не бот и в которых нет inline-клавиатуры, можно править в течение 48 часов. **Для каналов ограничения по времени в доке нет.** ⚠️ Раз в доке ничего нет, проверяем на старом посте.
- **Права бота.**
  - `can_post_messages` — публиковать в канале.
  - `can_edit_messages` по доке — «edit messages of other users», то есть чужие сообщения.
  - ⚠️ Явно не написано, хватает ли `can_post_messages`, чтобы бот правил **свои** посты. Безопаснее дать боту оба права.
- Общее ограничение раздела Updating messages: править можно только сообщения без клавиатуры или с inline-клавиатурой.
- Чтобы заменить само видео, есть `editMessageMedia`.

## 6. TikTok через Buffer

### Buffer
- **Справка Buffer.** Опубликованный через Buffer пост нельзя изменить или удалить из Buffer, это делается прямо в соцсети. Предлагается обходной путь: «Duplicate» из вкладки Sent и новая публикация ([How to duplicate posts in Buffer](https://support.buffer.com/article/660-share-posts-with-the-duplicate-feature)).
  - ⚠️ Сама страница справки при проверке закрылась защитой от ботов (Vercel Security Checkpoint). Формулировку мы видели только в выдаче поиска по support.buffer.com, страницу целиком не прочитали.
- **Новый GraphQL API Buffer** ([reference](https://developers.buffer.com/reference.html)).
  - Есть мутации `createPost`, `editPost` («Edit post for channel») и `deletePost`.
  - ⚠️ Для `editPost` не сказано, работает ли она для уже отправленных постов и меняет ли пост в соцсети. Скорее всего, она нужна для запланированных постов, но в доке этого нет.
  - В гайде [Posts and scheduling](https://developers.buffer.com/guides/posts-and-scheduling.html) прямо сказано: удаление поста в Buffer **не удаляет** его из соцсети. Статусы поста: Scheduled, Sent, Error.

### Сам TikTok
- В [Content Posting API](https://developers.tiktok.com/doc/content-posting-api-get-started) только создание публикаций:
  - `creator_info/query`;
  - `video/init`;
  - загрузка файла;
  - `content/init` для фото;
  - `status/fetch`.
- Подпись задаётся один раз, при публикации, в `post_info` ([Direct Post reference](https://developers.tiktok.com/doc/content-posting-api-reference-direct-post), scope `video.publish`). Методов правки или удаления опубликованного видео в доке нет.
- Вывод: подпись в TikTok правится только вручную в приложении TikTok.

## Что сделать на этапе реализации

1. **YouTube:** добавить scope `https://www.googleapis.com/auth/youtube.force-ssl` и заново авторизовать канал. Правку делать в три шага: `videos.list`, затем изменить поле, затем `videos.update` с полным `snippet` (title, categoryId, description, tags, defaultAudioLanguage). Иначе описание и теги сотрутся. Учитывать 50 единиц квоты за правку.
2. **Facebook:** для постов Страницы использовать `POST /{page-post-id}` с `message`. Хватает уже выданного `pages_manage_posts`. Для видео и Reels сначала проверить `POST /{video-id}` с `description` на тестовом ролике (⚠️ в доке нет списка полей).
3. **Instagram:** в интерфейсе не показывать кнопку «изменить подпись». Показывать подсказку «исправить можно только в приложении Instagram». Если понадобится выключать комментарии, нужен `instagram_manage_comments`.
4. **Threads:** кнопки правки нет. Если нужен сценарий «удалить и опубликовать заново», добавить разрешение `threads_delete` (лимит 100 удалений в сутки).
5. **Telegram:** `editMessageCaption` с лимитом 1024 символа, проверять длину до отправки. Дать боту в канале права `can_post_messages` и `can_edit_messages`. Проверить правку на посте старше 48 часов.
6. **TikTok через Buffer:** правки нет. В интерфейсе писать «исправить можно только в приложении TikTok».
7. Хранить у себя ID опубликованных постов по каждой площадке: `videoId` YouTube, `post_id` и `video_id` Facebook, `message_id` Telegram. Без них правку не сделать.
