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
