# API публикации: YouTube и TikTok

Дата исследования: 2026-12-21. Контекст: Hartmann Kazakhstan, только наши бизнес-аккаунты, бюджет минимальный. Источники — официальная документация и страницы цен. Всё, что не подтверждено первоисточником, помечено ⚠️.

## Главный вывод

- **YouTube: публикуем сами через YouTube Data API, бесплатно.** С 2 ноября 2026 года видео из непроверенных (не прошедших аудит) API-проектов **больше не блокируются в приватном режиме**: аудит для публичных Shorts не нужен. Загрузка видео идёт из отдельной квоты: 100 загрузок в день на проект, а нам нужно 1–3 в день.
- **TikTok: свой app не подходит, нужен посредник.** Пока app не прошёл аудит, все прямые публикации видны только автору (SELF_ONLY). А сам аудит TikTok прямо запрещает для нашего случая: в списке неприемлемых стоит «утилита, чтобы загружать контент в аккаунт(ы), которыми управляете вы или ваша команда». Значит, своим приложением публично в TikTok мы не опубликуем никогда.
- **Посредник для TikTok, по возрастанию цены:**
  1. **Buffer Free** — $0: 3 канала, бесплатный API, TikTok business-профили публикуются автоматически ⚠️ (нужно проверить на деле, что видео через API выходит публично).
  2. **Upload-Post Basic** — $24/мес или $16/мес при оплате за год. TikTok есть только с этого тарифа, в Free его нет.
  3. **Ayrshare** — от $149/мес. Для нас дорого.
- **Рекомендация:** YouTube — напрямую через API. TikTok — начать с бесплатного Buffer: подключить TikTok и проверить публичную публикацию. Если не подойдёт, взять Upload-Post Basic. Модуль публикации стоит строить так, чтобы для каждой Площадки можно было выбрать «напрямую» или «через посредника».

---

## 1. YouTube (Shorts на наш канал)

### Загрузка
- Метод `videos.insert`, URI `POST https://youtube.googleapis.com/upload/youtube/v3/videos`. Максимальный размер файла — 256 GiB. Нужен один из OAuth-скоупов, минимальный — `https://www.googleapis.com/auth/youtube.upload`. — https://developers.google.com/youtube/v3/docs/videos/insert
- **Квота:** «dedicated Video Uploads quota bucket (1 unit per call, with default limits of 100 uploads per day and 100 per minute per project)». — там же.
- Остальные методы делят квоту 10 000 единиц в день, ещё 100 вызовов в день отдельно выделено на `search.list`. Запись, изменение или удаление ресурса стоит обычно 50 единиц. — https://developers.google.com/youtube/v3/getting-started
- В истории изменений сказано, что раньше загрузка стоила около 1600 единиц. 4 декабря 2025 года её снизили примерно до 100, позже вынесли `videos.insert` и `search.list` в отдельные корзины квоты. Квоту можно увеличить через Quota Extension Form. — https://developers.google.com/youtube/v3/revision_history

### Аудит и приватность — главное изменение
- Запись от **2 ноября 2026** в revision history: «Videos uploaded through the videos.insert method from unverified API projects are no longer restricted to private viewing mode». Это отменяет правило от 28.07.2020. — https://developers.google.com/youtube/v3/revision_history
- Гайд по загрузке подтверждает: аудит API Compliance для `public` и `unlisted` больше не нужен. — https://developers.google.com/youtube/v3/guides/uploading_a_video
- Если не задать `status.privacyStatus`, видео выйдет как `public`. Но некоторые загрузки могут стать приватными по настройкам аккаунта автора. — revision history, та же запись.

### OAuth: подводный камень
- Если OAuth consent screen в статусе **Testing**, refresh token живёт **7 дней**: публикация молча сломается через неделю. — https://developers.google.com/identity/protocols/oauth2
- Поэтому приложение нужно перевести в **In production**. `youtube.upload` — чувствительный скоуп. ⚠️ Не проверено, нужна ли полная верификация Google, если авторизуется один наш аккаунт. Обычно непроверенное приложение просто показывает предупреждение «unverified app» и ограничено числом пользователей. Это надо проверить при настройке.

### Что считается Shorts
- Видео квадратное или вертикальное и не длиннее 3 минут: «square or vertical aspect ratio up to three minutes in length». Отдельного флага Shorts в API нет. — https://support.google.com/youtube/answer/15424877
- Видео загружается «как есть». Поэтому горизонтальный ролик или ролик длиннее 3 минут станет обычным видео, а не Shorts. Стоит показывать это Оператору или Админу в панели.
- С 3 ноября 2026 `thumbnails.set` умеет ставить обложки для Shorts (`shortsAspectRatio`). — revision history.

**Итог по YouTube:** напрямую, $0, без аудита. Нужны проект в Google Cloud, OAuth в статусе Production и хранение refresh token.

---

## 2. TikTok (Content Posting API)

### Два режима
- **Direct Post** (скоуп `video.publish`): видео публикуется, без открытия приложения TikTok. Перед публикацией обязательно запросить Query Creator Info. `privacy_level` выбирается из того, что вернул этот запрос: `PUBLIC_TO_EVERYONE`, `MUTUAL_FOLLOW_FRIENDS`, `FOLLOWER_OF_CREATOR`, `SELF_ONLY`. — https://developers.tiktok.com/doc/content-posting-api-get-started , https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
- **Upload to inbox / draft** (скоуп `video.upload`): видео уходит в черновики. Пользователь получает уведомление и **сам** заканчивает публикацию в приложении TikTok. Не больше 5 неопубликованных черновиков за 24 часа (`spam_risk_too_many_pending_share`). — https://developers.tiktok.com/doc/content-posting-api-reference-upload-video
- Ограничения обоих режимов: 6 запросов в минуту на токен. Ссылка для загрузки живёт 1 час. Для `PULL_FROM_URL` домен должен быть верифицирован. Файл до 64 MB можно отправить одним куском. — там же.

### Аудит и приватность
- «Until your app passes the Content Posting API audit, every direct post is restricted to private viewing.» — https://developers.tiktok.com/doc/content-posting-api-get-started
- До аудита публиковать могут не больше 5 пользователей за 24 часа, и только с видимостью `SELF_ONLY`. После аудита лимит — примерно 15 публикаций в день на аккаунт автора, общий для всех API-клиентов. — https://developers.tiktok.com/doc/content-sharing-guidelines
- Ошибка без аудита: `unaudited_client_can_only_post_to_private_accounts`. — https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
- **Наш случай аудит не пройдёт.** Content Sharing Guidelines требуют, чтобы приложение было «intended for a wide audience» и «not limited to internal groups/private use». В неприемлемых примерах прямо назван ❌ «A utility tool to help upload contents to the account(s) you or your team manages». — https://developers.tiktok.com/doc/content-sharing-guidelines
- App review тоже требует отдельного сайта, Privacy Policy, ToS и демо-видео. Там же сказано: «Apps must not be for private or personal use». — https://developers.tiktok.com/doc/app-review-guidelines
- Sandbox даёт до 10 своих аккаунтов без ревью, но «does not offer access to Content Posting API for public videos». — https://developers.tiktok.com/doc/add-a-sandbox
- ⚠️ Возможна лазейка: режим «в черновики» через sandbox. Видео приходит в TikTok, Оператор вручную жмёт «Опубликовать». Документация не говорит прямо, доступен ли `video.upload` в sandbox и не истекает ли sandbox. Это полуавтомат, и он противоречит духу правил.
- ⚠️ TikTok API for Business (Organic API) — по найденным материалам там аккаунты, упоминания и Spark Ads. Эндпоинта для публикации видео не подтверждено.

**Итог по TikTok:** напрямую публично нельзя. Нужен посредник, у которого уже есть одобренное (audited) приложение TikTok.

---

## 3. Платные посредники

| Сервис | Минимальная цена | TikTok | YouTube | API | Источник |
|---|---|---|---|---|---|
| **Buffer** Free | $0 (3 канала, 10 запланированных постов на канал) | да, TikTok business-профили, автопубликация | да (Shorts) | да: 5 ключей, 150 запросов за 15 мин, 600 в сутки, 1000 на канал в 30 дней | https://buffer.com/pricing |
| Buffer Essentials | $5/мес за канал ($60/год) | да | да | да | https://buffer.com/pricing |
| **Upload-Post** Free | $0: 2 профиля, 10 загрузок в месяц | **нет** (с Basic) | да | да | https://www.upload-post.com/pricing |
| Upload-Post Basic | $24/мес или $16/мес при оплате за год; 5 профилей, без лимита загрузок | да: `DIRECT_POST` / `MEDIA_UPLOAD`, `privacy_level` включая `PUBLIC_TO_EVERYONE` | да, `privacyStatus` public, unlisted или private | да | https://www.upload-post.com/pricing , https://docs.upload-post.com/api/upload-video.md |
| Ayrshare Premium | $149/мес, бесплатного тарифа нет, есть пробный период 28 дней | да ⚠️ (TikTok не указан по тарифам явно) | да ⚠️ | да | https://www.ayrshare.com/pricing/ |

### Снимают ли посредники проблему аудита TikTok
- Да, в этом их смысл: публикация идёт через их приложение, уже одобренное TikTok. В документации Upload-Post есть `PUBLIC_TO_EVERYONE` и режим `DIRECT_POST` по умолчанию. Если у TikTok кончился дневной лимит активных пользователей, есть автоматический откат в черновики (`fallback_to_inbox`). — https://docs.upload-post.com/api/upload-video.md
- ⚠️ Ни один посредник прямо не пишет «мы прошли аудит TikTok». Это видно только из того, что публичный режим доступен. Перед оплатой проверить на одном тестовом ролике.
- ⚠️ Buffer: в API видео прикрепляется как asset ID после загрузки через Hosting Media. На странице примера не описаны поля TikTok и YouTube: заголовок, приватность. — https://developers.buffer.com/examples/create-video-post.html , https://developers.buffer.com/index.md . По сторонним данным для TikTok может понадобиться PULL_FROM_URL ⚠️. Метрики в Buffer API — «for personal workflows and automations only, using a personal API key». Для наших аккаунтов это подходит.
- Лимит TikTok около 15 публикаций в день на аккаунт действует и через посредника: он общий для всех клиентов. Нам нужно 1–3 в день, этого хватает.

---

## 4. Рекомендуемый путь

| Площадка | Путь | Стоимость | Что сделать |
|---|---|---|---|
| YouTube | Напрямую, YouTube Data API `videos.insert` | $0 | Проект в Google Cloud, OAuth consent в статусе **Production** (иначе токен умрёт через 7 дней), скоуп `youtube.upload`, хранить refresh token. Предупреждать, если видео не вертикальное или длиннее 3 минут, иначе это не Shorts. |
| TikTok | Через посредника: сначала **Buffer Free**, запасной вариант — **Upload-Post Basic** | $0, иначе $16–24/мес | Подключить TikTok business-аккаунт к посреднику, проверить публичную публикацию через API на тестовом ролике. Свой TikTok-app не делать: аудит запрещает наш случай. |

Архитектурно: в модуле публикации у каждой Площадки должен быть свой «адаптер» (напрямую или через посредника), который выбирается в настройках панели. Тогда переход Buffer → Upload-Post или подключение других Площадок через посредника не потребует переписывать код.
