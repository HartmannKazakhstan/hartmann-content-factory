# Контент-завод Hartmann Kazakhstan

Сервис автопубликации видео: Оператор присылает видео в Telegram, сервис публикует его на 6 Площадок (YouTube, Instagram, TikTok, Telegram-канал, Facebook, Threads) с текстами от ИИ, сразу или после Одобрения. Дальше: ежедневный Отчёт аналитики и Подборка идей раз в 3 дня.

Сейчас проект на этапе решений и подготовки сервера. Кода сервиса пока нет.

## Как читать репозиторий

| Где | Что там |
|---|---|
| [`CONTEXT.md`](CONTEXT.md) | Словарь проекта: Видео, Публикация, Площадка, Оператор, Одобрение и т. д. |
| [`docs/wayfinder/map.md`](docs/wayfinder/map.md) | Карта: цель, принятые решения (одна строка на закрытый тикет), что ещё не определено, что вне рамок |
| [`docs/wayfinder/tickets/`](docs/wayfinder/tickets/) | Тикеты. У закрытых есть раздел `## Resolution` — как задача решена |
| [`docs/wayfinder/README.md`](docs/wayfinder/README.md) | Правила трекера: статусы, `assignee`, `blocked_by`, фронтир |
| [`docs/research/`](docs/research/) | Материалы исследований, на них ссылаются research-тикеты |
| [`docs/setup/`](docs/setup/) | Чек-листы настройки аккаунтов и приложений |

Источник правды по задачам — файлы тикетов. Таблица ниже и GitHub Issues — снимок на 21.12.2026, сами не обновляются.

## Статус тикетов

✅ закрыт — решение записано в `## Resolution`. 🔄 в работе — тикет взят (`assignee`). ⏳ открыт — ждёт, кто возьмёт.

| № | Тикет | Тип | Статус | Ждёт тикеты |
|---|---|---|---|---|
| 01 | [API публикации: Instagram, Facebook, Threads](docs/wayfinder/tickets/01-research-publish-meta.md) | research | ✅ закрыт | — |
| 02 | [API публикации: YouTube и TikTok](docs/wayfinder/tickets/02-research-publish-youtube-tiktok.md) | research | ✅ закрыт | — |
| 03 | [Приём видео ботом и публикация в Telegram-канал и VK](docs/wayfinder/tickets/03-research-publish-telegram-vk.md) | research | ✅ закрыт | — |
| 04 | [API аналитики наших аккаунтов на Площадках](docs/wayfinder/tickets/04-research-analytics-apis.md) | research | ✅ закрыт | — |
| 05 | [Источники вирусных роликов и самый дешёвый сборщик](docs/wayfinder/tickets/05-research-viral-sources.md) | research | ✅ закрыт | — |
| 06 | [Модели OpenAI для текстов, расшифровки и разборов](docs/wayfinder/tickets/06-research-openai-models.md) | research | ✅ закрыт | — |
| 07 | [Осмотр VPS и домена mydash.asia](docs/wayfinder/tickets/07-task-vps-audit.md) | task | ✅ закрыт | — |
| 08 | [Проверка бизнес-аккаунтов и создание приложений разработчика](docs/wayfinder/tickets/08-task-accounts-and-apps.md) | task | ✅ закрыт | 1, 2, 3 |
| 09 | [Жизненный цикл Видео и Публикации, модель настроек](docs/wayfinder/tickets/09-grilling-domain-lifecycle.md) | grilling | ✅ закрыт | — |
| 10 | [Стек, архитектура и хранение](docs/wayfinder/tickets/10-grilling-stack-architecture.md) | grilling | ✅ закрыт | 1, 2, 3, 6, 7 |
| 11 | [Прототип веб-панели](docs/wayfinder/tickets/11-prototype-panel-ux.md) | prototype | 🔄 в работе | 9 |
| 12 | [Запрос прав на публикацию видео в VK](docs/wayfinder/tickets/12-task-vk-access-request.md) | task | ✅ закрыт (VK вне рамок) | — |
| 13 | [DNS-запись для content.mydash.asia](docs/wayfinder/tickets/13-task-dns-content-subdomain.md) | task | ✅ закрыт | — |
| 14 | [Правка вышедших Публикаций через API Площадок](docs/wayfinder/tickets/14-research-edit-published-posts.md) | research | ✅ закрыт | — |
| 15 | [Безопасность и вход в панель](docs/wayfinder/tickets/15-grilling-security-access.md) | grilling | ✅ закрыт | 10 |
| 16 | [Подготовка сервера под сервис](docs/wayfinder/tickets/16-task-server-prep.md) | task | ✅ закрыт | 15 |
| 17 | [Закрыть вход по паролю в SSH](docs/wayfinder/tickets/17-task-ssh-hardening.md) | task | ✅ закрыт | 16 |
| 18 | [Формат Отчёта аналитики и его раздел в панели](docs/wayfinder/tickets/18-grilling-analytics-report.md) | grilling | ✅ закрыт | — |
| 19 | [Подборка идей: отбор, сценарии и раздел в панели](docs/wayfinder/tickets/19-grilling-ideas-digest.md) | grilling | ✅ закрыт | — |
| 20 | [Загрузка больших Видео через браузер на VPS](docs/wayfinder/tickets/20-research-browser-video-upload.md) | research | ✅ закрыт | — |

Итого: 19 закрыто, 1 в работе, 0 открыто.

## Секреты

Ключи и токены (OpenAI, Meta, Google, Buffer, бот Telegram) хранятся у владельца в менеджере паролей и на сервере в `.env` с правами 600. В репозиторий и в чат они не попадают; `.gitignore` закрывает `.env`, ключи, бэкапы и видео.
