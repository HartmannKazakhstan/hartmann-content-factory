# Контент-завод Hartmann Kazakhstan

Сервис автопубликации видео: Оператор присылает видео в Telegram, сервис публикует его на 6 Площадок (YouTube, Instagram, TikTok, Telegram-канал, Facebook, Threads) с текстами от ИИ, сразу или после Одобрения. Дальше: ежедневный Отчёт аналитики и Подборка идей раз в 3 дня.

Сервис работает на [content.mydash.asia](https://content.mydash.asia). Код лежит в [`app/`](app/), как его запустить и обновить сервер, написано в [`app/README.md`](app/README.md).

## Как читать репозиторий

| Где | Что там |
|---|---|
| [`app/`](app/) | Код сервиса: панель, бот, работник, автотесты, скрипты обновления сервера |
| [`CONTEXT.md`](CONTEXT.md) | Словарь проекта: Видео, Публикация, Площадка, Оператор, Одобрение и т. д. |
| [`docs/wayfinder/map.md`](docs/wayfinder/map.md) | Карта: цель, принятые решения (одна строка на закрытый тикет), что ещё не определено, что вне рамок |
| [`docs/wayfinder/tickets/`](docs/wayfinder/tickets/) | Тикеты. У закрытых есть раздел `## Resolution` — как задача решена |
| [`docs/wayfinder/README.md`](docs/wayfinder/README.md) | Правила трекера: статусы, `assignee`, `blocked_by`, фронтир |
| [`docs/research/`](docs/research/) | Материалы исследований, на них ссылаются research-тикеты |
| [`docs/setup/`](docs/setup/) | Чек-листы настройки аккаунтов и приложений |

Источник правды по задачам — файлы тикетов.

## Статус тикетов

Что решено и что осталось: [карта](docs/wayfinder/map.md), разделы «Решения» и «Ещё не определено». Статус тикета стоит в начале его файла в [`docs/wayfinder/tickets/`](docs/wayfinder/tickets/), задачи с теми же номерами есть в [Issues](https://github.com/HartmannKazakhstan/hartmann-content-factory/issues).

## Секреты

Ключи и токены (OpenAI, Meta, Google, Buffer, бот Telegram) хранятся у владельца в менеджере паролей и на сервере в `.env` с правами 600. В репозиторий и в чат они не попадают; `.gitignore` закрывает `.env`, ключи, бэкапы и видео.
