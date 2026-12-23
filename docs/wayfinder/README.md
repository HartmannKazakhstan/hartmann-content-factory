# Wayfinder: как устроен локальный трекер

- `map.md` — карта (метка `wayfinder:map`). Индекс решений, не хранилище.
- `tickets/NN-slug.md` — тикеты карты. Frontmatter:
  - `type`: research | prototype | grilling | task
  - `status`: open | closed
  - `assignee`: пусто = не взят; иначе кто взял (claim)
  - `blocked_by`: список номеров тикетов
- Тикет **разблокирован**, когда все тикеты из `blocked_by` закрыты.
- **Фронтир** = open + разблокирован + без assignee.
- Решение записывается в раздел `## Resolution` тикета, тикет закрывается, в `map.md` → «Решения» добавляется строка со ссылкой.
- Материалы research-тикетов лежат в `docs/research/`, тикет ссылается на них.
- **Задачи на GitHub** (HartmannKazakhstan/hartmann-content-factory → Issues) — копия тикетов, номер задачи = номер тикета, метка — `type`. Источник правды — файл тикета. Синхронно с файлом:
  - взял тикет (assignee) — метка `в работе` на задаче;
  - закрыл тикет — `gh issue close <N> -R HartmannKazakhstan/hartmann-content-factory`, метку `в работе` снять;
  - новый тикет — сразу задача с тем же номером и ссылкой на файл тикета (`gh issue create … --label <type>`).
