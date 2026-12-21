# Чек-лист: аккаунты и приложения разработчика

Тикет: [Проверка бизнес-аккаунтов и создание приложений разработчика](../wayfinder/tickets/08-task-accounts-and-apps.md).
Источники шагов: [publish-meta.md](../research/publish-meta.md), [publish-youtube-tiktok.md](../research/publish-youtube-tiktok.md), [telegram-vk.md](../research/telegram-vk.md), [analytics-apis.md](../research/analytics-apis.md).

Статус: пройден 21.12.2026, итог — в тикете. Всё бесплатно. Если где-то просят карту или оплату — остановитесь и напишите мне.

## Правило для ключей

- Ключи, токены, секреты и `api_hash` **не присылайте в чат**.
- До деплоя храните их в менеджере паролей, в одной записи «Контент-завод». При деплое перенесём в `.env` на сервере (права 600).
- В чат присылайте только отметки «готово» и несекретные факты (названия, ID страниц, статусы проверок).

## Адреса возврата OAuth (вписывать там, где просят Redirect URI)

| Куда | Адрес |
|---|---|
| Google | `https://content.mydash.asia/oauth/google/callback` |
| Meta (Facebook + Instagram) | `https://content.mydash.asia/oauth/meta/callback` |
| Threads | `https://content.mydash.asia/oauth/threads/callback` |

Сервиса по этим адресам ещё нет. Это нормально: адрес нужен только при подключении аккаунта.

---

## 1. Telegram (≈10 мин)

- [ ] В [@BotFather](https://t.me/BotFather): `/newbot`, имя вроде «Hartmann Контент-завод». **Токен бота** → в менеджер паролей.
- [ ] Добавить бота администратором Telegram-канала компании с правом **«Публикация сообщений»**. Остальные права не нужны.
- [ ] На [my.telegram.org](https://my.telegram.org) → API development tools: создать приложение (название любое, платформа Other). **api_id** и **api_hash** → в менеджер паролей. Они нужны локальному Bot API server, который снимает лимит 20 МБ на видео.

Прислать мне: @username бота, @username канала, «бот — админ канала: да».

## 2. Facebook + Instagram + Threads — одно приложение Meta (≈30 мин)

Проверка аккаунтов:
- [ ] Instagram компании — **профессиональный аккаунт типа «Бизнес»** (Настройки → Тип аккаунта).
- [ ] Instagram привязан к **Странице Facebook** компании (Meta Business Suite → Настройки → Аккаунты Instagram).
- [ ] Страница и Instagram лежат в **бизнес-портфолио** Hartmann Kazakhstan ([business.facebook.com](https://business.facebook.com)). Если портфолио нет — создайте, это бесплатно.
- [ ] У вашего личного Facebook есть полный доступ к Странице (как минимум задача «Создание контента»).
- [ ] Threads компании создан из того же Instagram.

Приложение:
- [ ] [developers.facebook.com/apps](https://developers.facebook.com/apps/) → Create app → тип **Business** → привязать к бизнес-портфолио Hartmann Kazakhstan.
- [ ] Добавить продукты: **Facebook Login for Business**, **Instagram**, сценарий **Threads API**.
- [ ] В Facebook Login for Business и в настройках Threads вписать адреса возврата из таблицы выше.
- [ ] App Roles → Roles: вы — **Admin**.
- [ ] App Roles → Roles → Add People → **Threads Tester** → аккаунт Threads компании. Затем в Threads: Настройки → Аккаунт → Разрешения для сайтов → принять приглашение.
- [ ] App settings → Basic: **App ID** и **App Secret** → в менеджер паролей. Для Threads свой **Threads App ID / Secret** (раздел Threads API) → туда же.
- [ ] Приложение оставить в режиме **Development**. App Review и Business Verification не запускать: для своих аккаунтов они не нужны. Проверим первым тестовым постом при реализации.

Прислать мне: название Страницы, @instagram, @threads, «Threads Tester принят: да», режим приложения.

## 3. YouTube — проект Google Cloud (≈20 мин)

- [ ] Понять, под каким Google-аккаунтом управляется YouTube-канал компании (если канал — аккаунт бренда, при входе нужно будет выбрать именно его).
- [ ] [console.cloud.google.com](https://console.cloud.google.com) → новый проект «content-factory».
- [ ] APIs & Services → Library → включить **YouTube Data API v3** и **YouTube Analytics API** (второй — на этап аналитики, включить сразу дешевле).
- [ ] OAuth consent screen (Google Auth Platform): тип **External**, название приложения, ваш email поддержки, авторизованный домен `mydash.asia`.
- [ ] Scopes / Data access: `youtube.upload`, `youtube.readonly`, `yt-analytics.readonly`.
- [ ] Audience → **Publish app** → статус **In production**. Это обязательно: в статусе Testing токен умирает через 7 дней и публикация молча ломается.
  - ⚠️ Google может предложить пройти верификацию. Пока **не подавайте** её — для одного нашего аккаунта достаточно предупреждения «unverified app». Напишите мне, что именно показал Google.
- [ ] Clients → Create client → **Web application** → Authorized redirect URI: адрес Google из таблицы. **Client ID** и **Client Secret** → в менеджер паролей.
- [ ] Credentials → Create credentials → **API key** (для поиска роликов в Подборке идей), ограничить его YouTube Data API v3 → в менеджер паролей.

Прислать мне: название канала, «In production: да/нет», что сказал Google про верификацию.

## 4. TikTok — через Buffer (≈15 мин)

Своё приложение TikTok **не делаем**: аудит TikTok запрещает наш случай, видео выходили бы только приватными.

- [ ] TikTok компании — **бизнес-аккаунт** (Настройки → Аккаунт → Переключиться на бизнес-аккаунт).
- [ ] Зарегистрироваться в [Buffer](https://buffer.com) на **бесплатном** тарифе (Free, 3 канала). Карту не вводить.
- [ ] В Buffer подключить канал **TikTok** компании.
- [ ] В настройках Buffer создать **API key** → в менеджер паролей.
- [ ] ⚠️ Главная проверка: опубликовать через Buffer вручную один короткий тестовый ролик в TikTok и посмотреть, вышел ли он **публичным** (не приватным, не в черновиках). Ролик потом можно удалить.

Прислать мне: «Buffer Free подключён», результат тестового ролика (публичный / приватный / черновик).

## 5. Уже есть, ничего не делать

- OpenAI — ваш ключ, перенесём в `.env` при деплое.
- DNS `content.mydash.asia` — готово.
- Apify (сборщик TikTok/Instagram для Подборки идей) — заведём на этапе «идеи», не сейчас.

---

## Итог для тикета

Когда пройдёте, пришлите сводку по пяти разделам. Я запишу в тикет, что сделано, какие проверки ещё идут, и закрою его.
